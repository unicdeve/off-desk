# off-desk

Approve or deny Claude Code permission requests, answer its multiple-choice questions, reply when it finishes, and start new tasks, from your phone.

## Setup

Needs macOS, [Bun](https://bun.sh), and [Tailscale](https://tailscale.com/download) signed in to the same account on your Mac and phone.

```sh
bun install
bun link            # makes the `off-desk` command available
off-desk install    # background service + Claude Code hooks

# expose the web app to your tailnet only, over HTTPS
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 4781

off-desk pair       # prints a QR code and a one-time code
```

On the iPhone: scan the QR code, **Share → Add to Home Screen**, open off-desk from the Home Screen, enter the code, tap **Turn on notifications**. Pair from the Home Screen app, not Safari (iOS keeps their cookies separate, and only the Home Screen app can receive push).

## Daily use

| | |
|---|---|
| Leaving your desk | Lock your Mac (⌃⌘Q). Or `off-desk away`, or tap **At desk** in the app |
| Coming back | Unlock your Mac. If you turned Away on yourself: `off-desk back`, or tap **Away** |
| Disable auto-away | `off-desk auto off` (and `on` to re-enable) |
| What's going on | `off-desk status` |
| Lost your phone | `off-desk unpair` |
| Remove it all | `off-desk uninstall` |

Requests show up in the app in both modes. **Away** adds push notifications and stops the Mac from idle-sleeping.

## How it works

- A `PermissionRequest` hook sends the request to the local service and waits up to 4 hours for an answer. The normal prompt stays on your Mac, so you can answer in either place.
- `PostToolUse`, `Stop`, `UserPromptSubmit` and `SessionEnd` hooks clear requests that were handled on the Mac.
- A second `Stop` hook waits in the background (`asyncRewake`) for up to 4 hours. Replying from the phone wakes the session with your message. It only runs in terminal and VS Code sessions, so `claude -p` is unaffected.
- **New task** runs `claude --bg` in a folder you've already trusted in Claude Code, editing that folder directly (no worktree). Pick it up on the Mac with `claude agents` or `claude attach <id>`.
- If the service is down, the hooks do nothing and Claude Code behaves as usual.

## Security

- Port 4780: hooks and CLI. Localhost only. **Never pass this port to `tailscale serve`.**
- Port 4781: the web app. Localhost, shared to your tailnet by `tailscale serve`. All data and actions require a paired device.
- Never use `tailscale funnel` with this. That would put it on the public internet.
- State, device token hashes and push keys live in `~/.off-desk/`.
- Notifications include the start of the command, so it can appear on your lock screen.

## Known limitations

- If you approve a long-running command on the Mac, its card stays until the command finishes.
- A closed MacBook lid will still put the Mac to sleep.
- Claude Code only. Codex is planned.

## Development

```sh
bun test test
```

The server runs as a background service (`com.off-desk.server`), so after changing anything in `src/` or adding a file to `web/`, restart it:

```sh
launchctl kickstart -k gui/$(id -u)/com.off-desk.server
```

Don't run `off-desk start` for this. It starts a second server in your terminal, which fails with `EADDRINUSE` because the service already holds the port. Changes to existing files in `web/` only need a reload, but a new file must be added to `assets` in `src/server.ts`, and that needs the restart. Logs are in `~/.off-desk/server.log`.
