/* A multi-token query must not lose all callable definitions to a crowd of
 * exact variable names. A named variable may be eligible without winning
 * the whole first page by virtue of the name boost alone. */
TEST(tool_search_graph_bm25_broad_variable_does_not_hide_callables) {
    cbm_mcp_server_t *srv = cbm_mcp_server_new(NULL);
    ASSERT_NOT_NULL(srv);
    cbm_store_t *store = cbm_mcp_server_store(srv);
    ASSERT_NOT_NULL(store);
    cbm_mcp_server_set_project(srv, "bm25-noise");
    bm25_unranked_labels_fixture(store, "bm25-noise");

    static const char *names[] = {"parse", "schema", "validate"};
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
        char qn[96];
        snprintf(qn, sizeof(qn), "bm25-noise.core.%s", names[i]);
        cbm_node_t node = {.project = "bm25-noise",
                           .label = "Function",
                           .name = names[i],
                           .qualified_name = qn,
                           .file_path = "core/validation.py",
                           .start_line = (int)i + 1,
                           .end_line = (int)i + 1};
        ASSERT_GT(cbm_store_upsert_node(store, &node), 0);
    }
    for (int i = 0; i < 12; i++) {
        char qn[96];
        snprintf(qn, sizeof(qn), "bm25-noise.examples.example_%02d.schema", i);
        cbm_node_t node = {.project = "bm25-noise",
                           .label = "Variable",
                           .name = "schema",
                           .qualified_name = qn,
                           .file_path = "examples/example.py",
                           .start_line = i + 1,
                           .end_line = i + 1};
        ASSERT_GT(cbm_store_upsert_node(store, &node), 0);
    }
    ASSERT_EQ(cbm_store_exec(store, "INSERT INTO nodes_fts(nodes_fts) VALUES('delete-all');"),
              CBM_STORE_OK);
    ASSERT_EQ(cbm_store_exec(store, "INSERT INTO nodes_fts(rowid, name, qualified_name, label, "
                                    "file_path) SELECT id, cbm_camel_split(name), qualified_name, "
                                    "label, file_path FROM nodes;"),
              CBM_STORE_OK);

    char *inner = bm25_noise_search(srv, "parse schema validate", NULL);
    ASSERT_NOT_NULL(inner);
    ASSERT_NOT_NULL(strstr(inner, "\"search_mode\":\"bm25\""));
    bool found_parse = strstr(inner, "\"bm25-noise.core.parse\",\"Function\"") != NULL;
    bool found_schema = strstr(inner, "\"bm25-noise.core.schema\",\"Function\"") != NULL;
    bool found_validate = strstr(inner, "\"bm25-noise.core.validate\",\"Function\"") != NULL;
    free(inner);
    cbm_mcp_server_free(srv);
    if (!found_parse || !found_schema || !found_validate) {
        FAIL("broad variable crowd displaced callable definitions");
    }
    PASS();
}

