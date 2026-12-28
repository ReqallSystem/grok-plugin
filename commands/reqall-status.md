---
name: reqall-status
description: Show Reqall sign-in, the bound project, and work waiting to be saved
disable-model-invocation: true
---

Run this command and show the user its output as it is:

```bash
node "${GROK_PLUGIN_ROOT}/scripts/reqall-status.mjs" "${SESSION_ID}" "${GROK_PLUGIN_DATA}"
```

Then say in one line whether the Reqall MCP tools are available to you in this
session. Do not call them to find out, and do not start other work.
