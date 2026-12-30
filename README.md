# Prompt notifications

Get a desktop notification and/or hear a sound when a prompt finishes, so you can step away from DSH without missing the result. The plugin watches DSH's own live Session status and fires once when a running prompt becomes idle. Failed prompts are reported separately.

## Where to configure it

Open **Settings → General → Notifications**, then adjust **Prompt notifications**. All choices are saved to the Host profile and shared by every DSH page that uses the same profile.

## Options

| Option | Default | What it does |
|---|---|---|
| Prompt notifications | On | Master switch for all prompt-finished alerts. |
| Desktop notification | On | Sends a native system notification with the Session name. The first use requires permission; the settings row shows **Allow** while permission is waiting, and explains the blocked state when permission is denied. |
| Sound | On | Plays a synthesized chime through the browser audio output. |
| Sound style | Soft chime | Chooses between **Soft chime**, **Bright bell**, and **Low ping**. |
| Only when DSH is in the background | On | Skips desktop notifications while the DSH window is focused and visible. Sound follows the next option. |
| Play sound while DSH is focused | On | Keeps the sound even when **Only when DSH is in the background** is on. The desktop notification stays muted while DSH is focused. |
| Notify when a prompt fails | On | Shows a separate error notification when a prompt fails. When off, failed prompts are not reported. |

**Send test** previews the currently selected notification types immediately, without waiting for a prompt. It respects the type switches and ignores the background-only filter, so a preview works while DSH is focused. The desktop switch also needs permission.

## Behavior and limits

- Notifications are delivered for top-level Sessions, not for internal subagent Sessions. Each prompt is reported once when it finishes; queued work that keeps the Session running delays the alert until the run is idle.
- By default, desktop alerts are skipped while the DSH window is focused and visible. Turn off **Only when DSH is in the background** to show desktop alerts while you are looking at DSH.
- **Play sound while DSH is focused** is on by default, so the chime still plays when you are inside the app while background-only alerts are enabled. Turn it off to keep both desktop and sound alerts silent while DSH is focused.
- Stopping a prompt yourself can still trigger the sound (when **Play sound while DSH is focused** is on) or a desktop notification if focused alerts are enabled. DSH does not expose a cancellation reason to this plugin, so a stopped prompt may be reported as finished.
- DSH must remain open, including when its window is in the background. Notifications are not persisted or replayed after DSH restarts.
- Desktop notifications use the browser Notification API. In Desktop they use the system notification center; in a web browser they require permission for the DSH origin. Selecting a desktop notification focuses DSH and opens its Session. The plugin keeps native notification sound silent and plays its own sound only when **Sound** is enabled.
- A failed save shows an inline error and leaves the previous accepted value visible.
- The plugin adds no tools, prompts, custom Session events, or external network requests. Its preferences live in the profile's settings document under the `prompt-notifications` namespace.
