# Ends only the copy that start.sh started with the same port, and waits until it is gone. FORCE=1 kills it, like a crash.
F="$SWITCHYARD_TESTS/run/pid-${CDP:=9333}"
[ -f "$F" ] || exit 0
P="$(cat "$F")"
if [ -z "$FORCE" ]; then
  CDP="$CDP" timeout 10 node "$(dirname "$0")/quit.mjs" 2>/dev/null
  for i in $(seq 1 120); do kill -0 "$P" 2>/dev/null || break; sleep 0.05; done
fi
kill -9 "$P" 2>/dev/null && [ -z "$FORCE" ] && echo "had to be ended by force"
for i in $(seq 1 100); do kill -0 "$P" 2>/dev/null || break; sleep 0.05; done
for i in $(seq 1 100); do curl -s -m 1 "http://127.0.0.1:$CDP/json" > /dev/null || break; sleep 0.05; done
rm -f "$F" "$F.win"
