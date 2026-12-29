# travel-map

Turns a Google Maps Timeline export into a vertical 1080x1920 travel video: satellite relief, trips matched to real streets, zooms into Baghdad, cuts on the beat.

    pip install numpy scipy opencv-python-headless pillow pyarrow shapely rasterio librosa
    mkdir -p cache && python3 fetch_roads.py && python3 fetch_dem.py && python3 fetch_imagery.py   # once
    python3 render.py location-history.json --song song.mp3 --start 12.5

- Reads the iPhone export (list), the Android export (`semanticSegments`) and old Takeout (`timelineObjects`).
- Without `--song` it synthesises an original 110 BPM track. With it, cuts follow the detected beats; pass `--bpm` if the guess is wrong.
- The first and last 500 m around home (longest-visited place) are hidden; `--show-home` disables that.
- `python3 demo.py` writes invented trips to `demo.json`; files named `demo*` get a DEMO badge.
- `--still 3,9` renders single frames. `python3 test_trips.py` checks the parsers.
- Map coverage is Iraq (38-50E, 28-38.5N). Personal exports, songs and renders are git-ignored.

Data: ESA WorldCover 2021 / Copernicus Sentinel-2, Terrain Tiles, OpenStreetMap via Overture Maps.
