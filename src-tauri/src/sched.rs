//! Local schedules. One sleeping thread exists only while something is scheduled.
use crate::{agents, flow, store::*, vault};
use chrono::{DateTime, Datelike, Duration as Days, Local, NaiveTime, TimeZone};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Condvar, Mutex},
    time::Duration,
};

static WAKE: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
static ON: Mutex<bool> = Mutex::new(false);
/// Workflows started by a schedule: workflow path to schedule id.
static RUNNING: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// The next time after `from` (ms) that a rule fires, in the computer's own time zone.
pub fn next(rule: &Value, from: i64) -> Option<i64> {
    let t = Local.timestamp_millis_opt(from).single()?;
    match st(rule, "every") {
        "once" => rule["at"].as_i64().filter(|a| *a > from),
        "minutes" => Some(from + rule["minutes"].as_i64().unwrap_or(60).clamp(5, 10_080) * 60_000),
        "hour" => Some(from - from.rem_euclid(3_600_000) + 3_600_000),
        e => {
            let at = NaiveTime::parse_from_str(st(rule, "time"), "%H:%M").unwrap_or(NaiveTime::from_hms_opt(9, 0, 0).unwrap());
            (0..9).find_map(|i| {
                let d = t.date_naive() + Days::days(i);
                let w = d.weekday().num_days_from_sunday() as i64;
                let ok = match e {
                    "weekdays" => (1..=5).contains(&w),
                    "week" => rule["days"].as_array().is_some_and(|a| a.iter().any(|x| x.as_i64() == Some(w))),
                    _ => true,
                };
                // On the day clocks move forward a time can be missing; use the next valid hour.
                let at = d.and_time(at);
                let x: Option<DateTime<Local>> = Local.from_local_datetime(&at).earliest().or_else(|| Local.from_local_datetime(&(at + Days::hours(1))).earliest());
                x.map(|x| x.timestamp_millis()).filter(|x| ok && *x > from)
            })
        }
    }
}
pub fn list() -> Vec<Value> {
    with_json("schedule.json", json!([]), |v| v.as_array().cloned().unwrap_or_default()).unwrap_or_default()
}
pub fn set(mut s: Value) -> Res {
    if st(&s, "id").is_empty() {
        s["id"] = json!(rand_hex(6));
    }
    if st(&s, "target").is_empty() {
        return Err("Pick what to run".into());
    }
    s["next"] = if s["on"] == false { Value::Null } else { json!(next(&s["rule"], now())) };
    if s["on"] != false && s["next"].is_null() {
        return Err("That time is in the past, or no day is picked".into());
    }
    with_json("schedule.json", json!([]), |v| {
        let a = v.as_array_mut().unwrap();
        match a.iter_mut().find(|x| x["id"] == s["id"]) {
            Some(x) => {
                s["history"] = x["history"].clone();
                *x = s.clone();
            }
            None => a.push(s.clone()),
        }
    })?;
    wake();
    Ok(s)
}
pub fn delete(id: &str) -> Res<()> {
    with_json("schedule.json", json!([]), |v| v.as_array_mut().unwrap().retain(|x| st(x, "id") != id))?;
    wake();
    Ok(())
}
/// Keeps the schedule entry of a workflow in step with its Schedule node.
pub fn sync_flow(p: &str, v: &Value) {
    let id = format!("flow-{}", vault::key(p));
    let node = v["nodes"].as_array().into_iter().flatten().find(|n| st(n, "type") == "schedule" && n["on"] == true);
    let old = list().into_iter().find(|s| st(s, "target") == p && st(s, "id").starts_with("flow-"));
    match node {
        Some(n) if old.as_ref().is_none_or(|o| o["rule"] != n["rule"]) => {
            if let Some(o) = &old {
                let _ = delete(st(o, "id"));
            }
            if let Err(e) = set(json!({ "id": id, "title": vault::stem(p), "kind": "flow", "target": p, "rule": n["rule"], "on": true })) {
                log(&format!("schedule for {p}: {e}"));
            }
        }
        None => {
            if let Some(o) = old {
                let _ = delete(st(&o, "id"));
            }
        }
        _ => {}
    }
}
fn record(id: &str, ok: bool, note: &str) {
    let _ = with_json("schedule.json", json!([]), |v| {
        if let Some(x) = v.as_array_mut().unwrap().iter_mut().find(|x| st(x, "id") == id) {
            if !x["history"].is_array() {
                x["history"] = json!([]);
            }
            let h = x["history"].as_array_mut().unwrap();
            h.insert(0, json!({ "ts": now(), "ok": ok, "note": clip(note, 200) }));
            h.truncate(30);
        }
    });
    core().emit("schedule", json!({}));
}
pub fn flow_done(p: &str, ok: bool, note: &str) {
    if let Some(id) = RUNNING.lock().unwrap().as_mut().and_then(|m| m.remove(p)) {
        record(&id, ok, note);
    }
}
pub fn run(id: &str) -> Res<()> {
    let s = list().into_iter().find(|s| st(s, "id") == id).ok_or("That schedule is gone")?;
    fire(&s);
    Ok(())
}
fn fire(s: &Value) {
    let (id, title, target) = (st(s, "id").to_string(), st(s, "title").to_string(), st(s, "target").to_string());
    if st(s, "kind") == "flow" {
        RUNNING.lock().unwrap().get_or_insert_with(HashMap::new).insert(target.clone(), id);
        if let Err(e) = flow::start(&target, st(s, "prompt"), "schedule") {
            flow_done(&target, false, &e);
            notify("schedule", &format!("{title} did not run"), &e, &target, false);
        }
        return;
    }
    let s = s.clone();
    std::thread::spawn(move || {
        // A folder as the target means a new chat each time.
        let p = if vault::kind(&target) == "chat" { Ok(target.clone()) } else { agents::new_chat(target.trim_matches('/'), &format!("{title} {}", Local::now().format("%Y-%m-%d %H%M")), &s["opts"]) };
        let tries = s["retries"].as_u64().unwrap_or(0).min(5) + 1;
        let r = p.and_then(|p| agents::get(&p)).and_then(|c| {
            let mut last = String::new();
            for i in 0..tries {
                if i > 0 {
                    std::thread::sleep(Duration::from_secs(30 * i));
                }
                let e = c.ask(agents::Prompt { text: st(&s, "prompt").into(), from: format!("Schedule: {title}"), ..Default::default() })?.recv().map_err(|e| e.to_string())?;
                if e.ok {
                    return Ok(e.text);
                }
                last = if e.stopped { "Stopped".into() } else { e.error };
                if e.stopped {
                    break;
                }
            }
            Err(last)
        });
        record(&id, r.is_ok(), &r.unwrap_or_else(|e| e));
    });
}

pub fn wake() {
    *WAKE.0.lock().unwrap() = true;
    WAKE.1.notify_all();
    core().emit("schedule", json!({}));
    start();
}
/// Starts the timer thread if anything is scheduled.
pub fn start() {
    let mut on = ON.lock().unwrap();
    if *on || !list().iter().any(|s| s["next"].is_i64()) {
        return;
    }
    *on = true;
    std::thread::spawn(|| loop {
        let t = now();
        let late = core().get("/schedule/runMissedHours").as_i64().unwrap_or(12).clamp(0, 168) * 3_600_000;
        let mut due = vec![];
        let mut soon: Option<i64> = None;
        let r = with_json("schedule.json", json!([]), |v| {
            for s in v.as_array_mut().into_iter().flatten() {
                let Some(n) = s["next"].as_i64() else { continue };
                if n <= t {
                    // A run missed while the computer was off happens once, if it is not too old.
                    if t - n <= late.max(120_000) {
                        due.push(s.clone());
                    } else {
                        let h = json!({ "ts": t, "ok": false, "note": "Missed: the app was closed" });
                        match s["history"].as_array_mut() { Some(a) => a.insert(0, h), None => s["history"] = json!([h]) }
                    }
                    s["next"] = json!(next(&s["rule"], t));
                    if s["next"].is_null() {
                        s["on"] = json!(false);
                    }
                }
                if let Some(n) = s["next"].as_i64() {
                    soon = Some(soon.map_or(n, |x: i64| x.min(n)));
                }
            }
        });
        if let Err(e) = r {
            log(&format!("schedule: {e}"));
        }
        due.iter().for_each(fire);
        let mut g = WAKE.0.lock().unwrap();
        if soon.is_none() && !*g {
            *ON.lock().unwrap() = false;
            return;
        }
        if !*g {
            // Short waits, so sleep and clock changes can't make a run very late.
            let ms = soon.map_or(0, |s| s - now()).clamp(50, 30_000) as u64;
            g = WAKE.1.wait_timeout(g, Duration::from_millis(ms)).unwrap().0;
        }
        *g = false;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn next_times() {
        let t = Local.with_ymd_and_hms(2026, 12, 19, 10, 30, 0).unwrap().timestamp_millis(); // a Saturday
        let at = |r: Value| Local.timestamp_millis_opt(next(&r, t).unwrap()).unwrap().format("%m-%d %H:%M").to_string();
        assert_eq!(at(json!({ "every": "day", "time": "09:00" })), "12-20 09:00");
        assert_eq!(at(json!({ "every": "day", "time": "11:00" })), "12-19 11:00");
        assert_eq!(at(json!({ "every": "weekdays", "time": "09:00" })), "12-21 09:00");
        assert_eq!(at(json!({ "every": "week", "time": "09:00", "days": [6] })), "12-26 09:00");
        assert_eq!(next(&json!({ "every": "once", "at": t - 1 }), t), None);
        assert_eq!(next(&json!({ "every": "week", "time": "09:00", "days": [] }), t), None);
        assert_eq!(next(&json!({ "every": "minutes", "minutes": 1 }), t), Some(t + 300_000));
    }
}
