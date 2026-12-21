# Starts a test copy of the app and waits for its window. CDP is its debug port, DATA its data folder, EXE the program.
RUN="$SWITCHYARD_TESTS/run"; mkdir -p "$RUN"
F="$RUN/pid-${CDP:=9333}"
if [ -f "$F" ] && kill -0 "$(cat "$F")" 2>/dev/null; then echo "already running"; exit 1; fi
# The copy must not see the settings or keys of an agent session that runs the tests.
for v in $(env | grep -oE "^(CLAUDE|ANTHROPIC|MCP_)[A-Z0-9_]*"); do unset "$v"; done
export SWITCHYARD_QUIET=1 SWITCHYARD_DATA="${DATA:-$RUN/data}"
export WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$CDP --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling ${ARGS:-}"
"$EXE" > "$RUN/out-$CDP.log" 2>&1 &
echo $! > "$F"
for i in $(seq 1 100); do curl -s -m 2 "http://127.0.0.1:$CDP/json" | grep -q '"type": "page"' && break; sleep 0.1; done
# Read only now: the Windows process id changes when the program takes over from the shell.
cat "/proc/$(cat "$F")/winpid" > "$F.win"
