"""
app.py
------
Flask backend server for the Delivery Route Optimizer web application.

Routes:
- GET  /         : Renders the main interactive map interface.
- POST /optimize : Validates submitted depot + delivery stops (and optional
                   real-road duration/distance matrices from OSRM), runs all
                   three optimization algorithms, and returns route order,
                   distance, estimated travel time, execution time, and stats.
"""

import json
import math
import re
import time
import urllib.parse
import urllib.request
from flask import Flask, jsonify, render_template, request

from algorithms import (
    build_distance_matrix,
    calculate_route_distance,
    genetic_algorithm,
    nearest_neighbor,
    two_opt,
)

app = Flask(__name__)

# Assumed average delivery vehicle speed in km/h for Haversine fallback estimates
AVERAGE_SPEED_KMH = 40.0

VALID_ALGORITHMS = {
    "nearest_neighbor": "Nearest Neighbor",
    "two_opt": "Nearest Neighbor + 2-opt",
    "genetic_algorithm": "Genetic Algorithm",
}

VALID_MODES = {"fastest_time", "shortest_distance"}


def _validate_matrix(raw_matrix, expected_size, label):
    """
    Validate an N x N numeric matrix submitted by the frontend (e.g. OSRM
    travel-time or road-distance matrix). Returns a float matrix or raises ValueError.
    """
    if not isinstance(raw_matrix, list) or len(raw_matrix) != expected_size:
        raise ValueError(f"{label} must be a {expected_size}x{expected_size} matrix.")

    matrix = []
    for row in raw_matrix:
        if not isinstance(row, list) or len(row) != expected_size:
            raise ValueError(f"{label} rows must each have {expected_size} entries.")
        parsed_row = []
        for val in row:
            try:
                num = float(val)
            except (TypeError, ValueError):
                raise ValueError(f"{label} contains non-numeric values.")
            if not math.isfinite(num) or num < 0:
                raise ValueError(f"{label} contains invalid or negative values.")
            parsed_row.append(num)
        matrix.append(parsed_row)
    return matrix


def _evaluate_route(
    route_indices,
    stops,
    dist_matrix,
    duration_matrix,
    exec_time_ms,
    unoptimized_dist,
    unoptimized_time,
    optimize_by,
):
    """
    Build a structured result dictionary for a computed route, reporting
    total distance (km), travel time (min), and % saved.
    """
    total_km = calculate_route_distance(route_indices, dist_matrix)

    if duration_matrix is not None:
        estimated_minutes = calculate_route_distance(route_indices, duration_matrix)
    else:
        estimated_minutes = (total_km / AVERAGE_SPEED_KMH) * 60.0

    # Compute savings % against the unoptimized route using the active goal
    if optimize_by == "fastest_time" and unoptimized_time > 0:
        savings_pct = ((unoptimized_time - estimated_minutes) / unoptimized_time) * 100.0
    elif unoptimized_dist > 0:
        savings_pct = ((unoptimized_dist - total_km) / unoptimized_dist) * 100.0
    else:
        savings_pct = 0.0

    ordered_stops = [
        {
            "index": idx,
            "name": stops[idx]["name"],
            "lat": stops[idx]["lat"],
            "lng": stops[idx]["lng"],
            "is_depot": idx == 0,
        }
        for idx in route_indices
    ]

    return {
        "route_indices": route_indices,
        "ordered_stops": ordered_stops,
        "total_distance_km": round(total_km, 2),
        "estimated_time_min": round(estimated_minutes, 1),
        "execution_time_ms": round(exec_time_ms, 3),
        "savings_percent": round(savings_pct, 2),
    }


@app.route("/")
def index():
    """Serve the main single-page web application."""
    return render_template("index.html")


def _fetch_json(url, headers=None, timeout=4):
    """Helper to perform an HTTP GET request returning parsed JSON."""
    req = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


@app.route("/geocode", methods=["GET"])
def geocode():
    """
    Search for an address, landmark, town, or godown location using free
    public geocoders (Nominatim -> Photon -> ArcGIS) or direct 'lat, lng' input.
    Running geocoding on the server avoids browser CORS issues and supplies
    the User-Agent header required by OpenStreetMap Nominatim.
    """
    query = (request.args.get("q") or "").strip()
    if not query:
        return jsonify({"error": "Please enter a location name or coordinates."}), 400

    # 1. Direct "lat, lng" coordinates support
    coord_match = re.match(
        r"^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$", query
    )
    if coord_match:
        lat = float(coord_match.group(1))
        lng = float(coord_match.group(2))
        if -90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0:
            return jsonify(
                {
                    "results": [
                        {
                            "shortName": f"Pin ({lat:.4f}, {lng:.4f})",
                            "fullAddress": f"GPS Coordinates: {lat:.6f}, {lng:.6f}",
                            "lat": lat,
                            "lng": lng,
                        }
                    ]
                }
            )
        return jsonify({"error": "Latitude/longitude values are out of range."}), 400

    encoded_q = urllib.parse.quote(query)

    # 2. Primary: OpenStreetMap Nominatim
    try:
        nom_url = (
            f"https://nominatim.openstreetmap.org/search"
            f"?format=json&addressdetails=1&limit=5&q={encoded_q}"
        )
        items = _fetch_json(
            nom_url,
            headers={
                "User-Agent": "DeliveryRouteOptimizer/1.0 (college-seminar-project)",
                "Accept": "application/json",
            },
        )
        if isinstance(items, list) and items:
            results = []
            for item in items:
                display = str(item.get("display_name") or "")
                parts = [p.strip() for p in display.split(",") if p.strip()]
                short_name = item.get("name") or ", ".join(parts[:2]) or query
                results.append(
                    {
                        "shortName": short_name,
                        "fullAddress": display or short_name,
                        "lat": float(item["lat"]),
                        "lng": float(item["lon"]),
                    }
                )
            return jsonify({"results": results})
    except Exception:
        pass

    # 3. Fallback 1: Komoot Photon (OpenStreetMap-based)
    try:
        photon_url = f"https://photon.komoot.io/api/?q={encoded_q}&limit=5"
        data = _fetch_json(
            photon_url,
            headers={"User-Agent": "DeliveryRouteOptimizer/1.0"},
        )
        features = data.get("features") or []
        if features:
            results = []
            for feat in features:
                props = feat.get("properties") or {}
                coords = (feat.get("geometry") or {}).get("coordinates") or []
                if len(coords) < 2:
                    continue
                lng, lat = float(coords[0]), float(coords[1])
                short_name = (
                    props.get("name")
                    or props.get("street")
                    or props.get("city")
                    or query
                )
                full_addr = ", ".join(
                    str(v)
                    for v in (
                        props.get("name"),
                        props.get("street"),
                        props.get("district"),
                        props.get("city"),
                        props.get("state"),
                        props.get("country"),
                    )
                    if v
                )
                results.append(
                    {
                        "shortName": short_name,
                        "fullAddress": full_addr or short_name,
                        "lat": lat,
                        "lng": lng,
                    }
                )
            if results:
                return jsonify({"results": results})
    except Exception:
        pass

    # 4. Fallback 2: ArcGIS World Geocoding (free forward search, no API key)
    try:
        arcgis_url = (
            "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/"
            f"findAddressCandidates?f=json&maxLocations=5&SingleLine={encoded_q}"
        )
        data = _fetch_json(arcgis_url)
        candidates = data.get("candidates") or []
        if candidates:
            results = []
            for cand in candidates:
                loc = cand.get("location") or {}
                addr = str(cand.get("address") or query)
                short_name = addr.split(",")[0].strip() or query
                results.append(
                    {
                        "shortName": short_name,
                        "fullAddress": addr,
                        "lat": float(loc["y"]),
                        "lng": float(loc["x"]),
                    }
                )
            if results:
                return jsonify({"results": results})
    except Exception:
        pass

    return jsonify({"results": []})


@app.route("/optimize", methods=["POST"])
def optimize():
    """
    Optimize a delivery route given a depot (index 0) and at least 2 stops.
    Supports both Haversine distance optimization and OSRM real-road
    fastest-time optimization when optional matrices are provided.
    """
    try:
        payload = request.get_json(silent=True)
        if not payload or not isinstance(payload, dict):
            return jsonify({"error": "Invalid JSON request body."}), 400

        raw_stops = payload.get("stops")
        selected_algo = payload.get("algorithm", "two_opt")
        optimize_by = payload.get("optimize_by", "shortest_distance")

        if selected_algo not in VALID_ALGORITHMS:
            return (
                jsonify(
                    {
                        "error": (
                            f"Unsupported algorithm '{selected_algo}'. "
                            f"Choose one of: {', '.join(VALID_ALGORITHMS.keys())}."
                        )
                    }
                ),
                400,
            )

        if optimize_by not in VALID_MODES:
            return (
                jsonify(
                    {
                        "error": (
                            f"Unsupported optimization mode '{optimize_by}'. "
                            f"Choose one of: {', '.join(VALID_MODES)}."
                        )
                    }
                ),
                400,
            )

        if not isinstance(raw_stops, list) or len(raw_stops) == 0:
            return (
                jsonify(
                    {"error": "Please set a depot and at least 2 delivery stops on the map."}
                ),
                400,
            )

        # Require Depot (1) + at least 2 delivery stops = 3 points minimum
        if len(raw_stops) < 3:
            return (
                jsonify(
                    {
                        "error": (
                            "At least 2 delivery stops (plus the depot) are required "
                            "to optimize a route."
                        )
                    }
                ),
                400,
            )

        # Validate and normalize each coordinate entry
        stops = []
        for idx, item in enumerate(raw_stops):
            if not isinstance(item, dict):
                return jsonify({"error": f"Stop #{idx + 1} has an invalid format."}), 400
            try:
                lat = float(item["lat"])
                lng = float(item["lng"])
            except (KeyError, TypeError, ValueError):
                return (
                    jsonify({"error": f"Stop #{idx + 1} is missing valid lat/lng numbers."}),
                    400,
                )

            if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
                return (
                    jsonify({"error": f"Stop #{idx + 1} coordinates are out of bounds."}),
                    400,
                )

            default_name = "Depot" if idx == 0 else f"Stop {idx}"
            name = str(item.get("name") or default_name).strip() or default_name
            stops.append({"name": name, "lat": lat, "lng": lng})

        n = len(stops)
        haversine_matrix = build_distance_matrix(stops)

        # Optional real-road matrices (from OSRM Table API)
        raw_road_dist = payload.get("road_distance_matrix")
        raw_duration = payload.get("duration_matrix")

        try:
            dist_matrix = (
                _validate_matrix(raw_road_dist, n, "road_distance_matrix")
                if raw_road_dist is not None
                else haversine_matrix
            )
            duration_matrix = (
                _validate_matrix(raw_duration, n, "duration_matrix")
                if raw_duration is not None
                else None
            )
        except ValueError as err:
            return jsonify({"error": str(err)}), 400

        # Choose which cost matrix the algorithms minimize:
        # - fastest_time: minimize real road travel minutes if available
        # - shortest_distance: minimize distance (road km if available, else Haversine km)
        if optimize_by == "fastest_time" and duration_matrix is not None:
            cost_matrix = duration_matrix
            cost_source = "osrm_fastest_time"
        elif raw_road_dist is not None:
            cost_matrix = dist_matrix
            cost_source = "osrm_road_distance"
        else:
            cost_matrix = haversine_matrix
            cost_source = "haversine"

        # Baseline: unoptimized click-order route [0, 1, 2, ..., N-1, 0]
        unoptimized_indices = list(range(n)) + [0]
        unoptimized_dist = calculate_route_distance(unoptimized_indices, dist_matrix)
        unoptimized_time = (
            calculate_route_distance(unoptimized_indices, duration_matrix)
            if duration_matrix is not None
            else (unoptimized_dist / AVERAGE_SPEED_KMH) * 60.0
        )

        unoptimized_result = _evaluate_route(
            unoptimized_indices,
            stops,
            dist_matrix,
            duration_matrix,
            0.0,
            unoptimized_dist,
            unoptimized_time,
            optimize_by,
        )

        # 1. Nearest Neighbor
        t0 = time.perf_counter()
        nn_route = nearest_neighbor(cost_matrix)
        nn_ms = (time.perf_counter() - t0) * 1000.0

        # 2. Nearest Neighbor + 2-opt Improvement
        t0 = time.perf_counter()
        nn_base = nearest_neighbor(cost_matrix)
        two_opt_route = two_opt(nn_base, cost_matrix)
        two_opt_ms = (time.perf_counter() - t0) * 1000.0

        # 3. Genetic Algorithm
        t0 = time.perf_counter()
        ga_route = genetic_algorithm(cost_matrix)
        ga_ms = (time.perf_counter() - t0) * 1000.0

        results = {
            "nearest_neighbor": _evaluate_route(
                nn_route,
                stops,
                dist_matrix,
                duration_matrix,
                nn_ms,
                unoptimized_dist,
                unoptimized_time,
                optimize_by,
            ),
            "two_opt": _evaluate_route(
                two_opt_route,
                stops,
                dist_matrix,
                duration_matrix,
                two_opt_ms,
                unoptimized_dist,
                unoptimized_time,
                optimize_by,
            ),
            "genetic_algorithm": _evaluate_route(
                ga_route,
                stops,
                dist_matrix,
                duration_matrix,
                ga_ms,
                unoptimized_dist,
                unoptimized_time,
                optimize_by,
            ),
        }

        return jsonify(
            {
                "selected_algorithm": selected_algo,
                "optimize_by": optimize_by,
                "cost_source": cost_source,
                "algorithm_labels": VALID_ALGORITHMS,
                "unoptimized": unoptimized_result,
                "results": results,
            }
        )

    except Exception as exc:
        # Friendly fallback so raw stack traces are never exposed to the UI
        app.logger.exception("Unexpected error while optimizing route: %s", exc)
        return (
            jsonify(
                {
                    "error": (
                        "An unexpected server error occurred while optimizing the route. "
                        "Please try again."
                    )
                }
            ),
            500,
        )


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
