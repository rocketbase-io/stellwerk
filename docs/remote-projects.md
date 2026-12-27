# Projects on another machine

stellwerk can open a project that lives on a server, in a container or in WSL. The window stays on your computer;
files, git, language servers and Claude Code run where the project is.

## Opening one

**Shell › Open Project on Another Machine…** lists what your computer already knows: hosts from `~/.ssh/config`,
running Docker containers and, on Windows, WSL distributions. Any other SSH target can be typed, for example
`me@server` or `me@server:2222`. With an SSH host selected, **Containers on this machine …** lists the containers
running on that server. After connecting you pick the project folder on the host.

**Shell › Open Project in Dev Container…** takes a folder on your computer that contains a
`.devcontainer/devcontainer.json`, builds and starts the container and opens the project inside it. stellwerk calls
the official CLI for this, so install it once with `npm install -g @devcontainers/cli`. If the container was stopped,
clicking the host badge on the project starts it again.

## What the host needs

- Linux. A Mac as the target does not work yet.
- git, and Claude Code if you want to run it there.
- Node.js 20 or newer. If it is missing, stellwerk offers to download Node into `~/.stellwerk-server`; nothing else
  on the machine changes. This works on x64 and arm64 with glibc, so not on Alpine.
- For SSH: a login that works from your terminal. If the server asks for a password, a passphrase or a host key
  confirmation, stellwerk opens a terminal for it and continues afterwards. On Windows only key or agent login works.

stellwerk copies a helper of about 1 MB to `~/.stellwerk-server` on the host and starts it over the same SSH
connection, `docker exec` or `wsl.exe`. It opens no port of its own. Deleting that folder removes everything
stellwerk put there.

## Terminals that keep running

If the host has `python3`, terminals belong to a small process on the host instead of to the connection. When the
connection drops or you quit stellwerk, the terminal and whatever runs in it, such as a Claude session, carry on.
stellwerk reattaches on its own once the host is reachable again and shows the output you missed.

Without `python3` the terminal ends with the connection. The tab stays, and after reconnecting it resumes its Claude
session.

## Ports

Start profiles run on the host. The page they serve reaches you through a forwarded local port, with the same number
if it is free. The preview and the Java debugger use the same forwarding.

## Not available on hosts

Plugins work with folders on your computer only. Projects on hosts are left out of the sync between devices and of
devices on the local network. The usage limits in the sidebar come from Claude Code running on your computer.
