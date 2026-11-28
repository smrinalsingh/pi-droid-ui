# Changelog

## [0.1.1] - 2026-11-28

### Changed

- Installed as a Pi package, the extension now hides the pi-subagents async widget and fleet view on load: it sets
  `asyncWidget` and `fleetView` to `false` in `~/.pi/agent/extensions/subagent/config.json` when they are not set
  (an explicit `true` is kept). The droid-ui tray and `↓` (fleet inspector) replace them. Restart Pi if they still
  show after updating.

## [0.1.0]

- Initial release.
