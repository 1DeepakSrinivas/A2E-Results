DROP VIEW v_resources;

CREATE VIEW v_resources AS
SELECT v.study,
    json_extract(s.definition, '$.device') AS device,
    v.power_modeled,
    v.model, v.variant, v.context,
    count(*) AS attempts,
    sum(v.passed AND NOT v.pending) AS successes,
    max(v.combined_peak_bytes) AS peak_bytes,
    min(v.available_min_bytes) AS available_min_bytes,
    max(v.peak_temperature_c) AS peak_temperature_c,
    avg(v.wall_ms) AS mean_wall_ms,
    avg(v.cpu_time_ms) AS mean_cpu_ms,
    sum(v.memory_exceeded) AS memory_exceeded,
    sum(v.energy_j) AS energy_j,
    count(v.energy_j) AS energy_reported,
    count(v.cpu_time_ms) AS cpu_reported,
    CASE WHEN count(*) FILTER (WHERE v.passed AND NOT v.pending AND v.energy_j IS NULL) = 0
        THEN sum(v.energy_j) / nullif(sum(v.passed AND NOT v.pending), 0)
    END AS joules_per_success,
    CASE WHEN count(*) FILTER (WHERE v.passed AND NOT v.pending AND v.cpu_time_ms IS NULL) = 0
        THEN sum(v.cpu_time_ms) / 1000.0 / nullif(sum(v.passed AND NOT v.pending), 0)
    END AS cpu_seconds_per_success
FROM v_run_summary v
JOIN studies s ON s.id = v.study
WHERE v.phase = 'measured' AND v.state = 'complete'
GROUP BY v.study, device, v.power_modeled, v.model, v.variant, v.context;
