/** Host half of the prompt-notifications bundle: preferences and the taskbar overlay. */

import Schema from '@deepseek-ai/schemastery'
import { BackgroundStatusBridge } from './bridge.js'

export const name = 'prompt-notifications'
export const inject = ['agents']

/** Profile options shown on this plugin's page in Plugins and in General → Notifications. */
export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .volatile()
    .description('Enable prompt notifications and the taskbar overlay.'),
  desktop: Schema.boolean()
    .default(true)
    .volatile()
    .description('Show a system desktop notification.'),
  sound: Schema.boolean()
    .default(true)
    .volatile()
    .description('Play a short sound when a prompt finishes.'),
  soundStyle: Schema.union(['chime', 'bell', 'ping'])
    .default('chime')
    .volatile()
    .description('Sound style used when sound is enabled.'),
  onlyWhenUnfocused: Schema.boolean()
    .default(true)
    .volatile()
    .description('Skip desktop notifications while DSH is focused; sound has its own focused option.'),
  soundWhenFocused: Schema.boolean()
    .default(true)
    .volatile()
    .description('Play sound while DSH is focused even when background-only alerts are enabled.'),
  notifyOnError: Schema.boolean()
    .default(true)
    .volatile()
    .description('Notify when a prompt ends with an error. When off, failed prompts are not reported.'),
  backgroundStatus: Schema.boolean()
    .default(true)
    .volatile()
    .description('Show a status pill at the Windows 11 taskbar running-pill position under the DSH icon, whether DSH is focused or in the background.'),
})

/**
 * The browser half owns in-app notification delivery and settings UI. The host
 * owns the live status fold and the Windows taskbar companion: plugins receive
 * no Electron window handle, so a small native helper applies ITaskbarList3
 * overlay icons and the hover tooltip.
 */
export function apply(ctx, config = {}) {
  ctx.effect(() => {
    const bridge = new BackgroundStatusBridge(ctx, config)
    return bridge.start()
  }, 'prompt-notifications: taskbar overlay')
}
