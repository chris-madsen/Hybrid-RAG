#!/usr/bin/env bash
# Shared explicit, fail-closed local context RPC policy inputs.
# Source only from the operator-owned checkout; no cluster or network effects.
load_local_context_policy() {
  context_external_llm_opt_in="${ACE_CONTEXT_EXTERNAL_LLM_OPT_IN:-false}"
  [[ "$context_external_llm_opt_in" == true || "$context_external_llm_opt_in" == false ]] \
    || { printf '%s\n' 'ACE_CONTEXT_EXTERNAL_LLM_OPT_IN must be true or false.' >&2; exit 2; }
  context_allowed_llm_providers_json="${ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON:-[]}"
  context_allowed_llm_models_json="${ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON:-}"
  [[ -n "$context_allowed_llm_models_json" ]] || context_allowed_llm_models_json='{}'
  context_allowed_llm_destinations_json="${ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON:-[]}"
  context_allowed_llm_data_classes_json="${ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON:-[]}"
  context_allowed_llm_streaming_routes_json="${ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON:-[]}"
  validate_json_shape() {
    local name="$1" raw="$2" expression="$3"
    if ! jq -e -s "length == 1 and (.[0] | ($expression))" >/dev/null <<<"$raw"; then
      printf 'Invalid JSON policy input: %s\n' "$name" >&2
      exit 2
    fi
  }
  json_string_array='type == "array" and all(.[]; type == "string" and length > 0)'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON "$context_allowed_llm_providers_json" "$json_string_array"
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON "$context_allowed_llm_destinations_json" "$json_string_array"
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON "$context_allowed_llm_data_classes_json" \
    'type == "array" and all(.[]; . == "private_source" or . == "private_conversation" or . == "project_document" or . == "public")'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON "$context_allowed_llm_models_json" \
    'type == "object" and all(to_entries[]; (.key | type == "string" and length > 0) and (.value | type == "array" and all(.[]; type == "string" and length > 0)))'
  validate_json_shape ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON "$context_allowed_llm_streaming_routes_json" \
    'type == "array" and all(.[]; type == "object" and (.provider | type == "string" and length > 0) and (.model | type == "string" and length > 0) and (.destination | type == "string" and length > 0))'
  if ! jq -e --argjson providers "$context_allowed_llm_providers_json" \
    --argjson models "$context_allowed_llm_models_json" \
    --argjson destinations "$context_allowed_llm_destinations_json" \
    'all(.[]; . as $route | ($providers | index($route.provider)) != null and (($models[$route.provider] // []) | index($route.model)) != null and ($destinations | index($route.destination)) != null)' \
    <<<"$context_allowed_llm_streaming_routes_json" >/dev/null; then
    printf '%s\n' 'Streaming route allowlist must be a subset of provider/model/destination allowlists.' >&2
    exit 2
  fi
  if [[ "$context_external_llm_opt_in" == true ]]; then
    for policy_json in "$context_allowed_llm_providers_json" "$context_allowed_llm_models_json" \
      "$context_allowed_llm_destinations_json" "$context_allowed_llm_data_classes_json"; do
      jq -e 'length > 0' >/dev/null <<<"$policy_json" || {
        printf '%s\n' 'External LLM opt-in requires non-empty provider, model, destination and data-class allowlists.' >&2
        exit 2
      }
    done
  fi
}
