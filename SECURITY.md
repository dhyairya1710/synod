# Reporting a security issue

Use [GitHub private vulnerability reporting](https://github.com/dhyairya1710/synod/security/advisories/new) if it is available. If GitHub offers no private form, open a [public issue](https://github.com/dhyairya1710/synod/issues/new) asking for a private contact channel. Leave exploit details and sensitive data out of public issues.

In private, include your operating system, Synod version or commit, installation method and a minimal reproduction using a disposable project. Explain the expected permission boundary and what happened.

Remove bootstrap URLs, credentials, API keys, local database files and private source code. A screenshot of your terminal can expose a one-use sign-in link.

## Preview precautions

- Use a trusted model endpoint. Check which requests leave the machine.
- Back up the project and review the entire diff before approving changes.
- Treat project instructions, model output and suggested commands as untrusted. Run project checks only in codebases you trust.
- Protect your local profile. Synod stores histories and file revisions in plaintext.
- If a write was interrupted, inspect the saved proposal and live file before trying again.
