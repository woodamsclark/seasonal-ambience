# Seasonal Ambience

Seasonal Ambience adds weather and seasonal effects to Obsidian notes and Canvas. On first run, it chooses the season from your device’s local date. **Automatic** switches at local midnight on March 1 (spring), June 1 (summer), September 1 (autumn), and December 1 (winter), following the Northern Hemisphere meteorological calendar. In **Settings → seasonal ambience**, choose a season to keep it year-round, or select **off**.

- Set how much material can accumulate for each effect. Tap to clear nearby buildup, or drag a finger to wipe the pollen film.
- Choose **retro** (15 fps), **efficient** (30 fps), or **standard** (60 fps) under **frame rate**.
- On devices that provide motion data, rain, snow, and leaves can follow the direction you tilt.
- Summer stays in daylight. Toggle sunshine and pollen independently, and set how much grass, flowering micro clover, and dandelions grow along the bottom. Dandelions sprout, bloom, release their seeds, and grow again.

## Manual installation

Extract the `seasonal-ambience` folder from the release ZIP into your vault’s `.obsidian/plugins/` folder. Reload Obsidian and enable **seasonal ambience** under **Community plugins**.

## Development

Run the test suite with `node tests/run.cjs`.
