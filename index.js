/** Host half of the prompt-notifications bundle: owns the persisted preference schema. */

import Schema from '@deepseek-ai/schemastery'

export const name = 'prompt-notifications'

/** Profile options shown on this plugin's page in Plugins and in General → Notifications. */
export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .volatile()
    .description('Notify when a prompt finishes or fails.'),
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
})

/**
 * The browser half owns notification delivery and settings UI. The Host half
 * only validates and persists the Config fields through the settings document.
 */
export function apply() {}
