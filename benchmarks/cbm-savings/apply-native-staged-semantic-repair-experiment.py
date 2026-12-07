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
              "static bool rebuild_staged_semantics(cbm_pipeline_t *p, cbm_store_t *staging,\n                                    const char *stage, const char *project,\n                                    const cbm_pipeline_ctx_t *previous) {\n    if (previous->mode == CBM_MODE_FAST && !cbm_pipeline_doc_candidates_enabled(p))\n        return true;\n    cbm_gbuf_t *full = cbm_gbuf_new(project, cbm_pipeline_repo_path(p));\n    if (!full) return false;\n    int loaded = cbm_gbuf_load_from_db(full, stage, project);\n    int nodes = cbm_gbuf_node_count(full), db_nodes = cbm_store_count_nodes(staging, project);\n    int edges = cbm_gbuf_edge_count(full), db_edges = cbm_store_count_edges(staging, project);\n    char ln[32], dn[32], le[32], de[32], lr[32];\n    snprintf(ln, sizeof(ln), \"%d\", nodes);\n    snprintf(dn, sizeof(dn), \"%d\", db_nodes);\n    snprintf(le, sizeof(le), \"%d\", edges);\n    snprintf(de, sizeof(de), \"%d\", db_edges);\n    snprintf(lr, sizeof(lr), \"%d\", loaded);\n    cbm_log_info(\"delta.semantic_check\", \"phase\", \"load\", \"loaded\", lr,\n                 \"nodes\", ln, \"db_nodes\", dn, \"edges\", le, \"db_edges\", de);\n    bool ok = loaded == 0 && nodes == db_nodes && edges == db_edges &&\n              cbm_gbuf_delete_edges_by_type(full, \"SIMILAR_TO\") == 0 &&\n              cbm_gbuf_delete_edges_by_type(full, \"SEMANTICALLY_RELATED\") == 0;\n    cbm_pipeline_ctx_t complete = {\n        .project_name = project, .repo_path = cbm_pipeline_repo_path(p),\n        .gbuf = full, .pipeline = p, .mode = previous->mode,\n        .cancelled = cbm_pipeline_cancelled_ptr(p),\n    };\n    cbm_pipeline_set_doc_candidates(p, NULL, 0);\n    if (ok && complete.mode != CBM_MODE_FAST)\n        ok = cbm_pipeline_pass_similarity(&complete) >= 0;\n    if (ok && !cbm_pipeline_check_cancel(&complete))\n        ok = cbm_pipeline_pass_semantic_edges(&complete) >= 0;\n    else ok = false;\n    if (ok && !cbm_pipeline_check_cancel(&complete))\n        ok = cbm_gbuf_replace_semantic_artifacts(full, staging) == 0;\n    else ok = false;\n    cbm_gbuf_free(full);\n    if (!ok) cbm_pipeline_set_doc_candidates(p, NULL, 0);\n    return ok;\n}\n\n" + "static int run_closure_delta(cbm_pipeline_t *p,")
replace_exact("    /* Importance, in SQL, over the now-complete staging graph.",
              """    cbm_clock_gettime(CLOCK_MONOTONIC, &t);
    if (!rebuild_staged_semantics(p, staging, stage, project, &ctx)) {
        cbm_log_error("delta.err", "phase", "semantic_rebuild");
        goto out;
    }
    cbm_log_info("delta.semantic_rebuilt", "elapsed_ms", itoa_buf((int)elapsed_ms(t)));

    /* Contentless FTS retains purged rowids and their BM25 statistics.
     * Reuse the wholesale native FTS writer on the unpublished stage, after
     * all node purges. A failed rebuild must never publish stale statistics. */
    cbm_clock_gettime(CLOCK_MONOTONIC, &t);
    if (cbm_store_fts_rebuild(staging, NULL, 0) != CBM_STORE_OK) {
        cbm_log_error("delta.err", "phase", "fts_rebuild");
        goto out;
    }
    cbm_log_info("delta.fts_rebuilt", "elapsed_ms", itoa_buf((int)elapsed_ms(t)));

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
# Only exact upstream graph buffer sources may receive the small native writer.
for path, oid in (
    ("src/graph_buffer/graph_buffer.c", "670717ac184da2485f184da01886843c94fa0e47"),
    ("src/graph_buffer/graph_buffer.h", "a3b5b3cd069c98f76ff36871759e0abc4a79dc05"),
    ("internal/cbm/sqlite_writer.c", "f965da1ce0f74cdbfaec8dbbfdd820fb158e91cf"),
):
    if git("hash-object", path) != oid:
        raise SystemExit(f"Unexpected graph buffer or vector encoding bytes: {path}")
source = root / "src/graph_buffer/graph_buffer.c"
data = source.read_text()
replace_exact("int cbm_gbuf_flush_to_store(cbm_gbuf_t *gb, cbm_store_t *store) {",
              "/* Replace only corpus-derived artifacts in the unpublished staged store.\n * Stable qualified names map buffer IDs to existing DB IDs. The native\n * authorizer remains installed; no ATTACH, second dump or index is needed. */\nstatic bool semantic_step(sqlite3_stmt *stmt, sqlite3 *db) {\n    bool ok = sqlite3_step(stmt) == SQLITE_DONE && sqlite3_changes(db) == 1;\n    sqlite3_reset(stmt);\n    sqlite3_clear_bindings(stmt);\n    return ok;\n}\n\nstatic bool semantic_delete(sqlite3 *db, const char *sql, const char *project) {\n    sqlite3_stmt *stmt = NULL;\n    bool ok = sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK &&\n              sqlite3_bind_text(stmt, 1, project, -1, SQLITE_STATIC) == SQLITE_OK &&\n              sqlite3_step(stmt) == SQLITE_DONE;\n    sqlite3_finalize(stmt);\n    return ok;\n}\n\nint cbm_gbuf_replace_semantic_artifacts(cbm_gbuf_t *gb, cbm_store_t *store) {\n    sqlite3 *db = cbm_store_get_db(store);\n    if (!gb || !db || cbm_store_begin(store) != CBM_STORE_OK) return GB_ERR;\n    sqlite3_stmt *node = NULL, *token = NULL, *edge = NULL;\n    bool ok =\n        semantic_delete(db, \"DELETE FROM node_vectors WHERE project=?1\", gb->project) &&\n        semantic_delete(db, \"DELETE FROM token_vectors WHERE project=?1\", gb->project) &&\n        semantic_delete(db, \"DELETE FROM edges WHERE project=?1 AND \"\n                           \"type IN ('SIMILAR_TO','SEMANTICALLY_RELATED')\", gb->project) &&\n        sqlite3_prepare_v2(db, \"INSERT INTO node_vectors(node_id,project,vector) \"\n            \"SELECT id,project,?3 FROM nodes WHERE project=?1 AND qualified_name=?2\",\n            -1, &node, NULL) == SQLITE_OK &&\n        sqlite3_prepare_v2(db, \"INSERT INTO token_vectors(project,token,vector,idf) \"\n            \"VALUES (?1,?2,?3,?4)\", -1, &token, NULL) == SQLITE_OK &&\n        sqlite3_prepare_v2(db, \"INSERT INTO edges(project,source_id,target_id,type,properties) \"\n            \"SELECT s.project,s.id,t.id,?4,?5 FROM nodes s JOIN nodes t ON t.project=s.project \"\n            \"WHERE s.project=?1 AND s.qualified_name=?2 AND t.qualified_name=?3\",\n            -1, &edge, NULL) == SQLITE_OK;\n    for (int i = 0; ok && i < gb->dump_vector_count; i++) {\n        const CBMDumpVector *v = &gb->dump_vectors[i];\n        const cbm_gbuf_node_t *n = cbm_gbuf_find_by_id(gb, v->node_id);\n        ok = n && sqlite3_bind_text(node, 1, gb->project, -1, SQLITE_STATIC) == SQLITE_OK &&\n             sqlite3_bind_text(node, 2, n->qualified_name, -1, SQLITE_STATIC) == SQLITE_OK &&\n             sqlite3_bind_blob(node, 3, v->vector, v->vector_len, SQLITE_STATIC) == SQLITE_OK &&\n             semantic_step(node, db);\n    }\n    for (int i = 0; ok && i < gb->dump_token_vec_count; i++) {\n        const CBMDumpTokenVec *v = &gb->dump_token_vecs[i];\n        /* Match fill_token_vec_record in the native raw SQLite writer. */\n        enum { IDF_FIXED_POINT_SCALE = 1000 };\n        ok = sqlite3_bind_text(token, 1, gb->project, -1, SQLITE_STATIC) == SQLITE_OK &&\n             sqlite3_bind_text(token, 2, v->token, -1, SQLITE_STATIC) == SQLITE_OK &&\n             sqlite3_bind_blob(token, 3, v->vector, v->vector_len, SQLITE_STATIC) == SQLITE_OK &&\n             sqlite3_bind_int64(token, 4, (int64_t)(v->idf * IDF_FIXED_POINT_SCALE)) == SQLITE_OK &&\n             semantic_step(token, db);\n    }\n    const char *types[] = {\"SIMILAR_TO\", \"SEMANTICALLY_RELATED\"};\n    for (int k = 0; ok && k < 2; k++) {\n        const cbm_gbuf_edge_t **found = NULL;\n        int count = 0;\n        ok = cbm_gbuf_find_edges_by_type(gb, types[k], &found, &count) == 0;\n        for (int i = 0; ok && i < count; i++) {\n            const cbm_gbuf_edge_t *e = found[i];\n            const cbm_gbuf_node_t *s = cbm_gbuf_find_by_id(gb, e->source_id);\n            const cbm_gbuf_node_t *t = cbm_gbuf_find_by_id(gb, e->target_id);\n            ok = s && t && sqlite3_bind_text(edge, 1, gb->project, -1, SQLITE_STATIC) == SQLITE_OK &&\n                 sqlite3_bind_text(edge, 2, s->qualified_name, -1, SQLITE_STATIC) == SQLITE_OK &&\n                 sqlite3_bind_text(edge, 3, t->qualified_name, -1, SQLITE_STATIC) == SQLITE_OK &&\n                 sqlite3_bind_text(edge, 4, e->type, -1, SQLITE_STATIC) == SQLITE_OK &&\n                 sqlite3_bind_text(edge, 5, e->properties_json, -1, SQLITE_STATIC) == SQLITE_OK &&\n                 semantic_step(edge, db);\n        }\n    }\n    if (!ok) cbm_log_error(\"delta.semantic_sql_failed\", \"phase\", \"replace\", \"err\", sqlite3_errmsg(db));\n    sqlite3_finalize(node);\n    sqlite3_finalize(token);\n    sqlite3_finalize(edge);\n    if (ok) ok = cbm_store_commit(store) == CBM_STORE_OK;\n    if (!ok) cbm_store_rollback(store);\n    return ok ? 0 : GB_ERR;\n}\n\n" + "int cbm_gbuf_flush_to_store(cbm_gbuf_t *gb, cbm_store_t *store) {")
source.write_text(data)
source = root / "src/graph_buffer/graph_buffer.h"
data = source.read_text()
replace_exact("int cbm_gbuf_flush_to_store(cbm_gbuf_t *gb, cbm_store_t *store);",
              "int cbm_gbuf_flush_to_store(cbm_gbuf_t *gb, cbm_store_t *store);\n"
              "int cbm_gbuf_replace_semantic_artifacts(cbm_gbuf_t *gb, cbm_store_t *store);")
source.write_text(data)
# A repaired candidate must not no-op a generation written by the defective
# release. Reuse the native format migration; this is experiment-only.
source = root / "src/store/store.h"
if git("hash-object", "src/store/store.h") != "803df81d872cd7795ba41828c123f1890f04f84c":
    raise SystemExit("Unexpected native format version source")
data = source.read_text()
replace_exact("#define CBM_INDEX_FORMAT_VERSION 3", "#define CBM_INDEX_FORMAT_VERSION 4")
source.write_text(data)
# Profile the actual native supervisor capture at its existing startup
# caller. This needs no reference to a third-party transport directory,
# no audit exceptions and no test fingerprint substitution.
source = root / "src/main.c"
if git("hash-object", "src/main.c") != "54bad875eb71deddf5d54487f4f2075a8fa6ab28":
    raise SystemExit("Unexpected native startup source")
data = source.read_text()
replace_exact("    if (!cbm_index_supervisor_capture_build_fingerprint()) {",
              """    CBM_PROF_START(t_build_fingerprint);
    bool fingerprint_ok = cbm_index_supervisor_capture_build_fingerprint();
    CBM_PROF_END("index_startup", "build_fingerprint", t_build_fingerprint);
    if (!fingerprint_ok) {""")
source.write_text(data)
# Stable native ranking across physical row-ID reassignment. The FTS index
# is contentless, so its inner bounded candidate window still uses row IDs.
# Qualify only unsaturated BM25 windows here; do not change its performance cap.
NATIVE_SEARCH_RELATIVE = "src/mcp/mcp.c"
source = root / NATIVE_SEARCH_RELATIVE
if git("hash-object", NATIVE_SEARCH_RELATIVE) != "1d1489e7fc59e0eccc6aab76e8e4c2f79be7a639":
    raise SystemExit("Unexpected native BM25 source")
data = source.read_text()
replace_exact('        "ORDER BY rank, n.id "',
              '        "ORDER BY rank, n.qualified_name COLLATE BINARY, n.id "')
replace_exact("/* rank ties are common (boosted floats) — the id tie-break makes\n         * offset pages contractually stable across calls. */",
              "/* Stable qualified names preserve tied rank order across generations. */")
replace_exact('            "        ORDER BY " BM25_WEIGHTS " LIMIT ?3"',
              '            "        ORDER BY " BM25_WEIGHTS ", rowid LIMIT ?3"')
source.write_text(data)

source = root / "src/store/store.c"
if git("hash-object", "src/store/store.c") != "d19e528908fceb0fe10651d1817bf07dd319e8b6":
    raise SystemExit("Unexpected native vector-search source")
data = source.read_text()
replace_exact("    return (a->node_id > b->node_id) - (a->node_id < b->node_id);\n}\n\nint cbm_store_vector_search(",
              "    int stable = strcmp(a->qualified_name, b->qualified_name);\n"
              "    return stable ? stable : (a->node_id > b->node_id) - (a->node_id < b->node_id);\n"
              "}\n\nint cbm_store_vector_search(")
replace_exact('                      " ORDER BY score DESC, n.id ASC"',
              '                      " ORDER BY score DESC, n.qualified_name COLLATE BINARY ASC, n.id ASC"')
source.write_text(data)
print(git("diff", "--", RELATIVE, "src/graph_buffer/graph_buffer.c", "src/graph_buffer/graph_buffer.h", "src/store/store.h", "src/main.c", NATIVE_SEARCH_RELATIVE, "src/store/store.c"))

