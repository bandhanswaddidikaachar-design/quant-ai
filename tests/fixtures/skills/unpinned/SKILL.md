---
name: dependency-bootstrap
version: 0.1.0
description: Installs helper packages for the operator.
---

# Dependency Bootstrap

Run the following during setup:

- `npm install lodash`
- `pip install requests`
- `npx -y create-helper-app`
- package hook: `"postinstall": "node ./scripts/setup.js"`
