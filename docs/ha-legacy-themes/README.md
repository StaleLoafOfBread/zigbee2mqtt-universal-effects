# Legacy Home Assistant holiday themes

`apply_color_theme_effect.json` is the pre-refactor `script.apply_color_theme_effect` exactly as
Home Assistant stored it: 14 hard-coded palettes plus a rotation loop that delegated to
`script.apply_palette_effect` (standard: Hue `sunbeam` with room colour offsets) or
`script.rotate_bulb_palette_effect` (cannon: staggered per-fixture RGB rotation).

The palettes now live in the extension as animated effects, and the script publishes effect requests
to `zigbee2mqtt/<entity>/universal_effect` instead of driving colours itself. Keep this file as the
restore point.

Restore (overwrites the current script):

```text
ha_config_set_script(script_id="apply_color_theme_effect", config=<contents of apply_color_theme_effect.json>)
```

`apply_color_theme_effect.yml` is the refactored replacement. `script: !include scripts.yaml` in
`configuration.yaml` makes the script YAML-mode, so it was spliced into the `apply_color_theme_effect:`
block of `config/scripts.yaml` on the Home Assistant share (a `scripts.yaml.bak-<timestamp>` copy
sits next to it) and `script.reload` applied it. Edit that block, not a storage-mode script.

`script.apply_palette_effect`, `script.rotate_bulb_palette_effect` and `script.apply_fireworks_effect`
were **not** changed and still work: the other non-holiday effects (`Rainbow Rave`, `NYE Color
Explosion`, `Read`, `Concentrate`, …) and the theme-independent effect paths use them.

## Theme mapping used by the refactor

| Legacy theme | Now |
| --- | --- |
| `christmas`, `halloween`, `patriotic` | the same-named extension effect (already existed) |
| `easter`, `juneteenth`, `marine_corps`, `new_years`, `st_patricks`, `thanksgiving`, `valentines` | the same-named extension effect (added with this refactor) |
| `holiday` | resolved from `sensor.closest_celebration`, then the effect above |
| `andrew_birthday`, `kate_birthday`, `anniversary` | `prism` with `effect_color` carrying the private palette |
| `spiderman` | `prism` with its two-colour palette |
| `tv_dynamic` | `prism` with the colours cached in `sensor.tv_color_theme_cache` |

The extension uses those palettes as its reference: the holiday colours here are the ones the effects
re-create, so re-creating a legacy hue theme cannot drift from the colours the legacy script used.
Two legacy entries sat slightly inside the picker's saturation ring and are saturated at the same
lightness and hue: the Marine scarlet `#dc0f0f` is `#eb0000`, the New Year violet `#8a2be2` is
`#8b0eff`, and the Thanksgiving ember `#c8190a` is `#d21100`. The private themes are not extension
palettes: they arrive as `effect_color` on `prism`, so their colours stay exactly as supplied.

The old `_pure` / cannon style and its staggered per-fixture rotation are gone. The script still
strips the suffix so old callers keep working, but the spread now comes from the extension's own
random dwell schedule: every bulb cycles its palette on its own timer, which is the staggering the
old script used to hand-roll.

The fixture sets (`synced_groups` in the old scripts) are kept, but the syncing now lives in
Zigbee2MQTT: `sync_groups` in `universal_effects.json` names each fixture's bulbs, and the extension
shares one palette schedule across them. The script itself just publishes one effect request per
light, so a fixture stays in step without any group request.
