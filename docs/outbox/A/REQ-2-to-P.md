# Weather input for Overview

Needed for C3 live planning. The HTTP router currently invokes `handleGetOverview({ ...ctx, tripId })` without weather. The handler returns `weather: ctx.weather ?? null`. Please supply the available `WeatherSnapshot` in the existing `GET /v1/overview` response when a forecast is available. Keep the missing case nullable.

An example is `{ "lat": 12.9716, "lon": 77.5946, "visibilityMetres": 800, "pm25": 140, "fetchedAtMs": 1797727200000, "quality": "full", "source": "open-meteo" }`. The client currently treats absence as a quality change, disables weather-based planning, and retains manual departure entry. Synthetic weather is limited to the explicit mock mode.
