#!/bin/sh
set -eu
cd "$(dirname "$0")"
[ -f data/runtime ] || { echo "No managed instance here."; exit 0; }
case "$(cat data/runtime)" in
  docker) docker compose stop ;;
  native)
    if ! pg_ctl -D data/postgres status >/dev/null 2>&1 && [ ! -S data/control.sock ]; then
      echo "Portiva is already stopped."
      exit 0
    fi
    node -e '
      const c=require("node:net").connect("data/control.sock",()=>c.write("stop"));
      c.setTimeout(5000,()=>c.destroy(Error("Timed out")));
      c.on("data",msg=>{if(String(msg)!=="stopping"){console.error("Instance busy. Retry after current operations finish.");process.exitCode=1}});
      c.on("error",e=>{console.error("Cannot reach local launcher:",e.message);process.exitCode=1})'
    for second in $(seq 1 60); do
      if [ ! -f data/postgres/postmaster.pid ]; then echo "Portiva stopped."; exit 0; fi
      sleep 1
    done
    echo "Shutdown timed out." >&2; exit 1 ;;
  *) echo "Unknown runtime" >&2; exit 1 ;;
esac
