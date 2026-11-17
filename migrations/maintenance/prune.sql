DELETE FROM samples
WHERE run_id IN (SELECT id FROM runs WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')))
   OR load_id IN (SELECT id FROM model_loads WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM checks
WHERE run_id IN (SELECT id FROM runs WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM tool_calls
WHERE run_id IN (SELECT id FROM runs WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM turns
WHERE run_id IN (SELECT id FROM runs WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM run_judgments
WHERE run_id IN (SELECT id FROM runs
WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM judge_calls
WHERE run_id IN (SELECT id FROM runs
WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915')));

DELETE FROM runs
WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915'));

DELETE FROM model_loads
WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915'));

DELETE FROM cases
WHERE study IN (SELECT id FROM studies WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915'));

DELETE FROM studies
WHERE substr(id,1,8) NOT IN ('b7380a3a','d75fc797','fddeb318','405dcb38','69bc73c0','37a641a3','30eb8f3a','3b94198e','dbcd7915');