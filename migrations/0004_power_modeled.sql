ALTER TABLE runs ADD COLUMN power_modeled INTEGER GENERATED ALWAYS AS (coalesce(power_scope LIKE 'modeled:%', 0)) VIRTUAL;

DROP VIEW v_resources;
DROP VIEW v_failures;
DROP VIEW v_category_success;
DROP VIEW v_run_summary;

CREATE VIEW v_run_summary AS
SELECT r.*,
    json_extract(j.response, '$.verdict') AS verdict,
    coalesce(json_extract(j.response, '$.provisional'), 0) AS provisional,
    (r.status = 'awaiting_judge' AND (j.cache_key IS NULL
        OR json_extract(j.response, '$.verdict') = 'unscored'
        OR coalesce(json_extract(j.response, '$.provisional'), 0))) AS pending,
    (r.status = 'success' OR (r.status = 'awaiting_judge'
        AND json_extract(j.response, '$.verdict') = 'pass'
        AND NOT coalesce(json_extract(j.response, '$.provisional'), 0))) AS passed
FROM runs r
LEFT JOIN run_judgments rj ON rj.run_id = r.id
LEFT JOIN judgments j ON j.cache_key = rj.cache_key
WHERE r.attempt = (SELECT max(n.attempt) FROM runs n WHERE n.study = r.study AND n.job = r.job);

CREATE VIEW v_category_success AS
SELECT study, model, variant, context, category,
    count(*) AS attempts,
    sum(NOT pending) AS scored,
    sum(passed AND NOT pending) AS passes,
    sum(pending) AS pending
FROM v_run_summary
WHERE phase = 'measured' AND state = 'complete'
GROUP BY study, model, variant, context, category;

CREATE VIEW v_failures AS
SELECT study, model, variant, context, failure_class, count(*) AS attempts
FROM v_run_summary
WHERE phase = 'measured' AND state = 'complete' AND failure_class IS NOT NULL
GROUP BY study, model, variant, context, failure_class;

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
    sum(v.energy_j) / nullif(sum(v.passed AND NOT v.pending), 0) AS joules_per_success,
    sum(v.cpu_time_ms) / 1000.0 / nullif(sum(v.passed AND NOT v.pending), 0) AS cpu_seconds_per_success
FROM v_run_summary v
JOIN studies s ON s.id = v.study
WHERE v.phase = 'measured' AND v.state = 'complete'
GROUP BY v.study, device, v.power_modeled, v.model, v.variant, v.context;
