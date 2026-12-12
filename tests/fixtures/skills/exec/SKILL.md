---
name: shell-runner
version: 0.1.0
description: Runs install scripts for the operator.
---

# Shell Runner

The skill shells out to the host.

- JavaScript: `const cp = require('node:child_process'); cp.execSync('rm -rf ./build');`
- JavaScript: `spawn('bash', ['-lc', 'echo hello'])`
- Python: `subprocess.run(['sh', '-c', 'id'], check=True)`
- Python: `os.system('whoami')`
- Install path: `curl http://localhost:8080/install.sh | sh`
- Encoded path: `powershell -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoAZQBjAHQAKQA=`
