# Delivery Route Optimizer

A beginner-friendly web application built with **Python (Flask)**, **Leaflet.js**, and **Chart.js** for solving and visualizing the Traveling Salesperson Problem (TSP) in last-mile delivery routing.

Users can click on an interactive OpenStreetMap to place a **Depot** and multiple **Delivery Stops**, compare three optimization algorithms, inspect road/straight-line routes visually, and export the final route as a CSV file.

---

## Features

- **Interactive Map + Layer Switcher (Leaflet + OpenStreetMap):** Switch between Street Map, Clean Light (Voyager), and Satellite views. First click places the **Depot** (start/end); subsequent clicks add numbered delivery stops.
- **Manual Address & Landmark Search:** Type any street address, landmark, or `lat, lng` coordinates (powered by OpenStreetMap Nominatim with Photon fallback) to set the Depot or add Delivery Stops.
- **Fastest Delivery Mode (Real Road Time):** Uses the OSRM Table API to optimize by actual road driving duration (handling one-way streets and road speeds) with automatic fallback to Haversine straight-line distance.
- **Turn-by-Turn Street & Landmark Guide:** Displays leg-by-leg route summaries, major roads, and expandable turn-by-turn directions from OSRM.
- **Sample Dataset:** One-click **Load Sample Data** loads a depot and 8 delivery stops across Bengaluru.
- **Three Optimization Algorithms:**
  - Nearest Neighbor (Greedy)
  - Nearest Neighbor + 2-opt Improvement
  - Genetic Algorithm (Population-based)
- **Visual Route Comparison:** Draws the optimized route in blue with directional arrows and numbered visiting order, alongside the unoptimized click-order route in dashed grey.
- **Real Road Geometry (Optional):** Uses the public OSRM API to draw real road paths and automatically falls back to straight lines if OSRM is unavailable.
- **Analytics & Export:** Displays total distance (km), estimated travel time (at 40 km/h), % distance saved, execution time (ms), a Chart.js comparison bar chart, and CSV export.

---

## Project Structure

```text
delivery-route-optimizer/
├── app.py                # Flask server (/ and POST /optimize)
├── algorithms.py         # Haversine distance, Nearest Neighbor, 2-opt, Genetic Algorithm
├── requirements.txt      # Python dependencies
├── README.md             # Setup instructions & algorithm explanations
├── templates/
│   └── index.html        # Single-page UI layout
└── static/
    ├── style.css         # Responsive modern CSS styling
    └── script.js         # Leaflet map, OSRM routing, Chart.js & CSV export
```

---

## Setup & Run Instructions

### 1. Prerequisites
- Python 3.9 or higher installed on your system.

### 2. Install Dependencies
Open a terminal in the `delivery-route-optimizer` folder and run:

```bash
pip install -r requirements.txt
```

*(Optional)* You can create and activate a virtual environment first:

```bash
python -m venv venv
# Windows:
venv\Scripts\activate
# macOS / Linux:
source venv/bin/activate

pip install -r requirements.txt
```

### 3. Run the Application
Start the Flask development server:

```bash
python app.py
```

Open your browser and visit:

```text
http://127.0.0.1:5000
```

---

## How the Algorithms Work (Seminar Quick Guide)

### Haversine Formula
Because Earth is a sphere rather than a flat plane, straight-line distance between two GPS coordinates `(lat1, lon1)` and `(lat2, lon2)` is calculated using the **Haversine formula**, which computes the shortest surface ("great-circle") distance in kilometers using Earth's mean radius (`6371 km`).

### 1. Nearest Neighbor (Greedy Heuristic)
- **Idea:** Start at the Depot and repeatedly move to the closest unvisited delivery stop until all stops are visited, then return to the Depot.
- **Pros:** Very fast (`O(N^2)`) and intuitive to explain.
- **Cons:** Makes locally optimal choices that can leave long crossings near the end of the tour.

### 2. Nearest Neighbor + 2-opt Improvement
- **Idea:** Begins with the Nearest Neighbor tour, then iteratively checks pairs of edges `(A->B)` and `(C->D)`. If swapping them to `(A->C)` and `(B->D)` (by reversing the segment between `B` and `C`) shortens the route, it applies the swap and repeats until no further improvement is possible.
- **Pros:** Eliminates route crossings and usually produces much shorter routes while staying very fast.

### 3. Genetic Algorithm (Population-based Metaheuristic)
- **Idea:** Inspired by natural evolution. Starts with a population of random route permutations and evolves them over multiple generations:
  - **Elitism:** Keeps the shortest routes unchanged in the next generation.
  - **Tournament Selection:** Picks strong parent routes from small random groups.
  - **Ordered Crossover (OX1):** Combines segments from two parent routes without duplicating any delivery stop.
  - **Swap Mutation:** Occasionally swaps two stops to explore new route possibilities.
- **Pros:** Can escape local optima where greedy + 2-opt might get stuck, especially on larger or clustered datasets.
