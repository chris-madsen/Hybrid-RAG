#!/usr/bin/env python3
"""Build a research-only staged semantic repair from exact MIT upstream source."""
import argparse
import subprocess
from pathlib import Path

REVISION = "a7158ac2f48ca646b4527341b76f930f2aeff87e"
SOURCE_BLOB = "99df053e41a1c6de031fa3cd4f40840361a41f18"
RELATIVE = "src/pipeline/pipeline_incremental.c"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("checkout", type=Path)
root = parser.parse_args().checkout.resolve(strict=True)
source = root / RELATIVE
def git(*args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

if git("rev-parse", "HEAD") != REVISION or git("hash-object", RELATIVE) != SOURCE_BLOB:
    raise SystemExit("Unexpected upstream source revision or bytes")
if git("status", "--porcelain", "--untracked-files=no"):
    raise SystemExit("Refuse to patch modified upstream checkout")
data = source.read_text()
def replace_exact(old, new):
    global data
    if data.count(old) != 1:
        raise SystemExit(f"Unexpected source anchor: {old[:80]}")
    data = data.replace(old, new)

# The legacy test route still uses its original whole-graph passes. The
# production closure route skips the incorrect proxy semantic calculations.
replace_exact("    if (ctx->mode <= CBM_MODE_MODERATE) {\n        cbm_clock_gettime(CLOCK_MONOTONIC, &t);\n        rc = cbm_pipeline_pass_similarity(ctx);",
              "    if (score_importance && ctx->mode <= CBM_MODE_MODERATE) {\n        cbm_clock_gettime(CLOCK_MONOTONIC, &t);\n        rc = cbm_pipeline_pass_similarity(ctx);")
replace_exact("    if (ctx->mode <= CBM_MODE_MODERATE || cbm_pipeline_doc_candidates_enabled(ctx->pipeline)) {\n        cbm_clock_gettime(CLOCK_MONOTONIC, &t);\n        rc = cbm_pipeline_pass_semantic_edges(ctx);",
              "    if (score_importance && (ctx->mode <= CBM_MODE_MODERATE || cbm_pipeline_doc_candidates_enabled(ctx->pipeline))) {\n        cbm_clock_gettime(CLOCK_MONOTONIC, &t);\n        rc = cbm_pipeline_pass_semantic_edges(ctx);")
# Insert the candidate before the native closure executor. The upstream
# source and its MIT notice are kept in the source checkout.
replace_exact("static int run_closure_delta(cbm_pipeline_t *p,",
              "/* Research-only candidate: recompute corpus-derived artifacts from the\n * completed native staging graph, not the proxy graph. Use the existing\n * native raw writer for vector encoding (including IDF quantization).\n * No additional persistent index or retrieval algorithm. */\nstatic bool semantic_sql_project(sqlite3 *db, const char *sql, const char *project) {\n    sqlite3_stmt *stmt = NULL;\n    bool ok = sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK &&\n              sqlite3_bind_text(stmt, 1, project, -1, SQLITE_TRANSIENT) == SQLITE_OK &&\n              sqlite3_step(stmt) == SQLITE_DONE;\n    sqlite3_finalize(stmt);\n    return ok;\n}\n\nstatic int64_t semantic_sql_count(sqlite3 *db, const char *sql, const char *project) {\n    sqlite3_stmt *stmt = NULL;\n    int64_t result = -1;\n    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK &&\n        sqlite3_bind_text(stmt, 1, project, -1, SQLITE_TRANSIENT) == SQLITE_OK &&\n        sqlite3_step(stmt) == SQLITE_ROW) {\n        result = sqlite3_column_int64(stmt, 0);\n    }\n    sqlite3_finalize(stmt);\n    return result;\n}\n\nstatic bool semantic_copy_artifacts(cbm_store_t *staging, const char *scratch,\n                                    const char *project) {\n    sqlite3 *db = cbm_store_get_db(staging);\n    if (!db) return false;\n    sqlite3_stmt *attach = NULL;\n    bool attached = sqlite3_prepare_v2(db, \"ATTACH DATABASE ?1 AS semantic_rebuild\", -1,\n                                       &attach, NULL) == SQLITE_OK &&\n                    sqlite3_bind_text(attach, 1, scratch, -1, SQLITE_TRANSIENT) == SQLITE_OK &&\n                    sqlite3_step(attach) == SQLITE_DONE;\n    sqlite3_finalize(attach);\n    if (!attached) return false;\n\n    /* Fail closed if remapped native dump identities differ from the staged\n     * graph. QNs are unique within a project. No raw row IDs are reused. */\n    int64_t source_nodes = semantic_sql_count(db,\n        \"SELECT count(*) FROM semantic_rebuild.nodes WHERE project=?1\", project);\n    int64_t target_nodes = semantic_sql_count(db,\n        \"SELECT count(*) FROM main.nodes WHERE project=?1\", project);\n    int64_t unmapped = semantic_sql_count(db,\n        \"SELECT count(*) FROM semantic_rebuild.nodes f LEFT JOIN main.nodes n \"\n        \"ON n.project=f.project AND n.qualified_name=f.qualified_name \"\n        \"WHERE f.project=?1 AND (n.id IS NULL OR n.label<>f.label OR \"\n        \"coalesce(n.file_path,'')<>coalesce(f.file_path,''))\", project);\n    int64_t vectors = semantic_sql_count(db,\n        \"SELECT count(*) FROM semantic_rebuild.node_vectors WHERE project=?1\", project);\n    int64_t tokens = semantic_sql_count(db,\n        \"SELECT count(*) FROM semantic_rebuild.token_vectors WHERE project=?1\", project);\n    int64_t edges = semantic_sql_count(db,\n        \"SELECT count(*) FROM semantic_rebuild.edges WHERE project=?1 \"\n        \"AND type IN ('SIMILAR_TO','SEMANTICALLY_RELATED')\", project);\n    bool began = source_nodes >= 0 && source_nodes == target_nodes && unmapped == 0 &&\n                 vectors >= 0 && tokens >= 0 && edges >= 0 &&\n                 sqlite3_exec(db, \"BEGIN IMMEDIATE\", NULL, NULL, NULL) == SQLITE_OK;\n    bool ok = began &&\n        semantic_sql_project(db, \"DELETE FROM main.node_vectors WHERE project=?1\", project) &&\n        semantic_sql_project(db, \"DELETE FROM main.token_vectors WHERE project=?1\", project) &&\n        semantic_sql_project(db, \"DELETE FROM main.edges WHERE project=?1 \"\n            \"AND type IN ('SIMILAR_TO','SEMANTICALLY_RELATED')\", project) &&\n        semantic_sql_project(db, \"INSERT INTO main.node_vectors(node_id,project,vector) \"\n            \"SELECT n.id,v.project,v.vector FROM semantic_rebuild.node_vectors v \"\n            \"JOIN semantic_rebuild.nodes f ON f.id=v.node_id AND f.project=v.project \"\n            \"JOIN main.nodes n ON n.project=f.project AND n.qualified_name=f.qualified_name \"\n            \"WHERE v.project=?1\", project) && sqlite3_changes64(db) == vectors &&\n        semantic_sql_project(db, \"INSERT INTO main.token_vectors(project,token,vector,idf) \"\n            \"SELECT project,token,vector,idf FROM semantic_rebuild.token_vectors WHERE project=?1\",\n            project) && sqlite3_changes64(db) == tokens &&\n        semantic_sql_project(db, \"INSERT INTO main.edges(project,source_id,target_id,type,properties) \"\n            \"SELECT e.project,s.id,t.id,e.type,e.properties FROM semantic_rebuild.edges e \"\n            \"JOIN semantic_rebuild.nodes fs ON fs.id=e.source_id AND fs.project=e.project \"\n            \"JOIN semantic_rebuild.nodes ft ON ft.id=e.target_id AND ft.project=e.project \"\n            \"JOIN main.nodes s ON s.project=fs.project AND s.qualified_name=fs.qualified_name \"\n            \"JOIN main.nodes t ON t.project=ft.project AND t.qualified_name=ft.qualified_name \"\n            \"WHERE e.project=?1 AND e.type IN ('SIMILAR_TO','SEMANTICALLY_RELATED')\", project)\n            && sqlite3_changes64(db) == edges;\n    if (ok) ok = sqlite3_exec(db, \"COMMIT\", NULL, NULL, NULL) == SQLITE_OK;\n    if (!ok && began) (void)sqlite3_exec(db, \"ROLLBACK\", NULL, NULL, NULL);\n    bool detached = sqlite3_exec(db, \"DETACH DATABASE semantic_rebuild\", NULL, NULL, NULL)\n                    == SQLITE_OK;\n    return ok && detached;\n}\n\nstatic bool rebuild_staged_semantics(cbm_pipeline_t *p, cbm_store_t *staging,\n                                    const char *stage, const char *project,\n                                    const cbm_pipeline_ctx_t *previous) {\n    if (previous->mode == CBM_MODE_FAST && !cbm_pipeline_doc_candidates_enabled(p))\n        return true;\n    cbm_gbuf_t *full = cbm_gbuf_new(project, cbm_pipeline_repo_path(p));\n    if (!full) return false;\n    char *scratch = NULL;\n    bool ok = cbm_gbuf_load_from_db(full, stage, project) == 0 &&\n              cbm_gbuf_node_count(full) == cbm_store_count_nodes(staging, project) &&\n              cbm_gbuf_edge_count(full) == cbm_store_count_edges(staging, project) &&\n              cbm_gbuf_delete_edges_by_type(full, \"SIMILAR_TO\") == 0 &&\n              cbm_gbuf_delete_edges_by_type(full, \"SEMANTICALLY_RELATED\") == 0;\n    cbm_pipeline_ctx_t complete = {\n        .project_name = project, .repo_path = cbm_pipeline_repo_path(p),\n        .gbuf = full, .pipeline = p, .mode = previous->mode,\n        .cancelled = cbm_pipeline_cancelled_ptr(p),\n    };\n    cbm_pipeline_set_doc_candidates(p, NULL, 0);\n    if (ok && complete.mode != CBM_MODE_FAST)\n        ok = cbm_pipeline_pass_similarity(&complete) >= 0;\n    if (ok && !cbm_pipeline_check_cancel(&complete))\n        ok = cbm_pipeline_pass_semantic_edges(&complete) >= 0;\n    else ok = false;\n    if (ok && !cbm_pipeline_check_cancel(&complete)) {\n        scratch = cbm_pipeline_create_staging_path(stage);\n        ok = scratch && cbm_gbuf_dump_to_sqlite(full, scratch) == 0 &&\n             semantic_copy_artifacts(staging, scratch, project);\n    } else ok = false;\n    cbm_gbuf_free(full);\n    if (scratch) {\n        cbm_pipeline_discard_stage(scratch);\n        free(scratch);\n    }\n    if (!ok) cbm_pipeline_set_doc_candidates(p, NULL, 0);\n    return ok;\n}\n\n" + "static int run_closure_delta(cbm_pipeline_t *p,")
replace_exact("    /* Importance, in SQL, over the now-complete staging graph.",
              """    cbm_clock_gettime(CLOCK_MONOTONIC, &t);
    if (!rebuild_staged_semantics(p, staging, stage, project, &ctx)) {
        cbm_log_error("delta.err", "phase", "semantic_rebuild");
        goto out;
    }
    cbm_log_info("delta.semantic_rebuilt", "elapsed_ms", itoa_buf((int)elapsed_ms(t)));

    /* Importance, in SQL, over the now-complete staging graph.""")
replace_exact("            .doc_candidates_in_place = cbm_pipeline_doc_candidates_enabled(p),",
              """            .doc_candidates = cbm_pipeline_doc_candidates(p, NULL),
            .doc_candidate_count = 0,
            .doc_candidates_in_place = false,""")
replace_exact("        int index_mode = cbm_pipeline_get_mode(p);\n        cbm_pipeline_generation_t generation = {",
              """        int index_mode = cbm_pipeline_get_mode(p);
        int semantic_doc_count = 0;
        const cbm_doc_candidate_t *semantic_docs = cbm_pipeline_doc_candidates(p, &semantic_doc_count);
        cbm_pipeline_generation_t generation = {""")
replace_exact("            .doc_candidates = cbm_pipeline_doc_candidates(p, NULL),\n            .doc_candidate_count = 0,",
              "            .doc_candidates = semantic_docs,\n            .doc_candidate_count = semantic_doc_count,")
source.write_text(data)
print(git("diff", "--", RELATIVE))
