"""
algorithms.py
-------------
Core distance calculation and route optimization algorithms for the
Delivery Route Optimizer project.

All routes use index 0 as the Depot (start and end point) and indices
1..N-1 as the delivery stops. Every returned route starts and ends at 0,
forming a closed delivery loop (Traveling Salesperson Problem variant).
"""

import math
import random
from typing import List, Dict, Any


def haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """
    Calculate the great-circle distance (in kilometers) between two points
    on Earth specified in decimal degrees using the Haversine formula.
    """
    earth_radius_km = 6371.0

    # Convert latitude and longitude from degrees to radians
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    # Haversine formula
    a = (
        math.sin(delta_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))

    return earth_radius_km * c


def build_distance_matrix(points: List[Dict[str, Any]]) -> List[List[float]]:
    """
    Precompute an N x N symmetric matrix of Haversine distances (in km)
    between all points so algorithms can look up distances in O(1) time.
    """
    n = len(points)
    matrix = [[0.0] * n for _ in range(n)]

    for i in range(n):
        for j in range(i + 1, n):
            dist = haversine(
                points[i]["lat"],
                points[i]["lng"],
                points[j]["lat"],
                points[j]["lng"],
            )
            matrix[i][j] = dist
            matrix[j][i] = dist

    return matrix


def calculate_route_distance(route: List[int], dist_matrix: List[List[float]]) -> float:
    """
    Compute the total distance (in km) of a closed route list such as
    [0, 2, 1, 3, 0].
    """
    if len(route) < 2:
        return 0.0

    total = 0.0
    for i in range(len(route) - 1):
        total += dist_matrix[route[i]][route[i + 1]]
    return total


def nearest_neighbor(dist_matrix: List[List[float]]) -> List[int]:
    """
    Nearest Neighbor (Greedy Heuristic):
    Start at the depot (index 0). At each step, move to the closest
    unvisited delivery stop until all stops are visited, then return to 0.

    Time Complexity: O(N^2)
    """
    n = len(dist_matrix)
    if n == 0:
        return []
    if n == 1:
        return [0, 0]

    unvisited = set(range(1, n))
    route = [0]
    current = 0

    while unvisited:
        # Pick the unvisited stop with minimum distance from current stop
        next_stop = min(unvisited, key=lambda stop: dist_matrix[current][stop])
        route.append(next_stop)
        unvisited.remove(next_stop)
        current = next_stop

    # Return to the depot to complete the loop
    route.append(0)
    return route


def two_opt(route: List[int], dist_matrix: List[List[float]]) -> List[int]:
    """
    2-opt Local Search Improvement:
    Takes an existing closed route (e.g., from Nearest Neighbor) and
    repeatedly reverses sub-segments between indices i and j whenever doing
    so uncrosses paths and reduces total distance.
    Depot (start/end index 0) remains fixed.

    Time Complexity: O(N^2) per pass
    """
    best_route = route[:]
    n = len(best_route)

    # Fewer than 4 stops in the closed route ([0, 1, 0] or shorter) cannot be reordered
    if n <= 4:
        return best_route

    best_dist = calculate_route_distance(best_route, dist_matrix)
    improved = True
    while improved:
        improved = False
        # Indices 0 and n-1 are the depot; only swap internal delivery segments
        for i in range(1, n - 2):
            for j in range(i + 1, n - 1):
                candidate = (
                    best_route[:i]
                    + list(reversed(best_route[i : j + 1]))
                    + best_route[j + 1 :]
                )
                candidate_dist = calculate_route_distance(candidate, dist_matrix)

                # Using full route cost handles both symmetric (Haversine)
                # and asymmetric (one-way road) cost matrices accurately.
                if candidate_dist + 1e-9 < best_dist:
                    best_route = candidate
                    best_dist = candidate_dist
                    improved = True

    return best_route


def _ordered_crossover(
    parent1: List[int], parent2: List[int], rng: random.Random
) -> List[int]:
    """
    Ordered Crossover (OX1) for permutation chromosomes:
    Copies a random slice from parent1 and fills remaining positions
    in the relative order they appear in parent2, avoiding duplicate stops.
    """
    length = len(parent1)
    if length < 2:
        return parent1[:]

    start, end = sorted(rng.sample(range(length), 2))
    child = [None] * length
    child[start : end + 1] = parent1[start : end + 1]

    used = set(child[start : end + 1])
    p2_remaining = [gene for gene in parent2 if gene not in used]

    p2_idx = 0
    for idx in range(length):
        if child[idx] is None:
            child[idx] = p2_remaining[p2_idx]
            p2_idx += 1

    return child


def _swap_mutation(chromosome: List[int], mutation_rate: float, rng: random.Random) -> List[int]:
    """
    Swap Mutation:
    With probability `mutation_rate`, swap two randomly chosen stops in the tour.
    """
    mutated = chromosome[:]
    if len(mutated) >= 2 and rng.random() < mutation_rate:
        i, j = rng.sample(range(len(mutated)), 2)
        mutated[i], mutated[j] = mutated[j], mutated[i]
    return mutated


def _tournament_selection(
    population: List[List[int]],
    distances: List[float],
    rng: random.Random,
    k: int = 4,
) -> List[int]:
    """
    Select the best chromosome among `k` randomly sampled candidates.
    """
    sample_indices = rng.sample(range(len(population)), min(k, len(population)))
    best_idx = min(sample_indices, key=lambda idx: distances[idx])
    return population[best_idx]


def genetic_algorithm(
    dist_matrix: List[List[float]],
    population_size: int = 100,
    generations: int = 250,
    mutation_rate: float = 0.2,
    elite_size: int = 10,
    seed: int = 42,
) -> List[int]:
    """
    Genetic Algorithm (Population-based Metaheuristic):
    Evolves a population of candidate delivery permutations over multiple
    generations using:
      1. Elitism (preserving top-performing routes)
      2. Tournament selection
      3. Ordered Crossover (OX1)
      4. Swap mutation

    Returns the best closed route [0, ..., 0] found.
    """
    n = len(dist_matrix)
    if n == 0:
        return []
    if n == 1:
        return [0, 0]

    stop_indices = list(range(1, n))
    if len(stop_indices) == 1:
        return [0] + stop_indices + [0]
    if len(stop_indices) == 2:
        route_a = [0, stop_indices[0], stop_indices[1], 0]
        route_b = [0, stop_indices[1], stop_indices[0], 0]
        return (
            route_a
            if calculate_route_distance(route_a, dist_matrix)
            <= calculate_route_distance(route_b, dist_matrix)
            else route_b
        )

    rng = random.Random(seed)

    # Create initial random population of delivery stop permutations
    population = []
    for _ in range(population_size):
        chrom = stop_indices[:]
        rng.shuffle(chrom)
        population.append(chrom)

    def tour_distance(chrom: List[int]) -> float:
        return calculate_route_distance([0] + chrom + [0], dist_matrix)

    best_chrom = None
    best_dist = float("inf")

    for _ in range(generations):
        distances = [tour_distance(chrom) for chrom in population]

        # Track the best solution seen across all generations
        for chrom, dist in zip(population, distances):
            if dist < best_dist:
                best_dist = dist
                best_chrom = chrom[:]

        # Sort population by shortest distance for elitism
        ranked_indices = sorted(range(len(population)), key=lambda idx: distances[idx])
        next_population = [population[idx][:] for idx in ranked_indices[:elite_size]]

        # Generate offspring to refill the rest of the population
        while len(next_population) < population_size:
            parent1 = _tournament_selection(population, distances, rng)
            parent2 = _tournament_selection(population, distances, rng)
            child = _ordered_crossover(parent1, parent2, rng)
            child = _swap_mutation(child, mutation_rate, rng)
            next_population.append(child)

        population = next_population

    return [0] + best_chrom + [0]
