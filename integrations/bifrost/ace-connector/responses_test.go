package connector

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNativeResponsesV2ProjectionPreservesFunctionCallAndReasoning(t *testing.T) {
	original := []byte(`{"model":"openai/gpt-test","store":false,"stream":true,"reasoning":{"effort":"high"},"tools":[{"type":"function","name":"read_file"}],"input":[{"role":"user","content":"find handler"},{"type":"reasoning","id":"r1","encrypted_content":"opaque"},{"type":"function_call","call_id":"call_1","name":"read_file","arguments":"{}"},{"type":"function_call_output","call_id":"call_1","output":"handler found"}]}`)
	projected := original
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/ace-context/v3/project" || r.Header.Get("Authorization") != "Bearer native-test" {
			t.Errorf("request must use authenticated native v2 route")
			w.WriteHeader(401)
			return
		}
		var envelope map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&envelope); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		var protocol, schema, received string
		_ = json.Unmarshal(envelope["protocol"], &protocol)
		_ = json.Unmarshal(envelope["schemaVersion"], &schema)
		_ = json.Unmarshal(envelope["bodyBase64"], &received)
		if protocol != "openai.responses" || schema != "ace.context.v3" || received != base64.StdEncoding.EncodeToString(original) {
			t.Error("v2 request must bind untouched native provider input")
			w.WriteHeader(409)
			return
		}
		decision := ResponsesV2Decision{
			Kind: "PREPARED", ReasonCode: "POLICY_ONLY_PREPARED",
			BaseBodySHA256: digest(original), ProjectedBodySHA256: digest(projected),
			BodyBase64: base64.StdEncoding.EncodeToString(projected), ProjectionReceipt: "test-receipt",
		}
		_ = json.NewEncoder(w).Encode(decision)
	}))
	defer server.Close()
	client := Client{Endpoint: server.URL + "/internal/ace-context/v3/project", AuthToken: "native-test"}
	decision, validatedBody, err := client.ProjectNativeResponsesAndApply(context.Background(), ResponsesV2Request{
		RequestID: "request-1", AttemptGroupID: "request-1", AgentSessionID: "session-1",
		WorkspaceID: "workspace-1", Provider: "openai", Model: "openai/gpt-test",
		DataClass: "private", DeadlineEpochMs: time.Now().Add(time.Minute).UnixMilli(),
		Body: original, Attestation: validHostAttestation(t, 0),
	})
	if err != nil {
		t.Fatalf("native projection: %v", err)
	}
	if string(validatedBody) != string(projected) { t.Fatal("single-pass validated bytes differ") }
	applied, err := ApplyNativeResponses(original, decision)
	if err != nil || string(applied) != string(projected) {
		t.Fatalf("native replay must remain byte-bound: %v", err)
	}
}

func TestNativeResponsesRejectsProtectedMutationAndHiddenState(t *testing.T) {
	original := []byte(`{"model":"openai/gpt-test","store":false,"input":[{"type":"function_call_output","call_id":"call_1","output":"found"}],"reasoning":{"effort":"high"}}`)
	for _, bad := range []string{
		strings.Replace(string(original), "call_1", "other_call", 1),
		strings.Replace(string(original), "high", "low", 1),
		strings.Replace(string(original), "false", "true", 1),
		strings.Replace(string(original), "\"input\":[", "\"previous_response_id\":\"hidden\",\"input\":[", 1),
	} {
		decision := ResponsesV2Decision{Kind:"PREPARED", ReasonCode:"POLICY_ONLY_PREPARED", BaseBodySHA256:digest(original), ProjectedBodySHA256:digest([]byte(bad)), BodyBase64:base64.StdEncoding.EncodeToString([]byte(bad)), ProjectionReceipt:"receipt"}
		if _, err := ApplyNativeResponses(original, decision); err == nil { t.Fatal("mutated native body accepted") }
	}
}

func TestNativeResponsesStreamingProjectionPreservesStreamFlagAndProtectedItems(t *testing.T) {
	original := []byte(`{"model":"openai/gpt-test","store":false,"stream":true,"reasoning":{"effort":"high"},"input":[{"role":"user","content":"continue"},{"type":"reasoning","id":"rs_1","encrypted_content":"opaque"},{"type":"function_call","call_id":"call_1","name":"read_file","arguments":"{}"},{"type":"function_call_output","call_id":"call_1","output":"done"}]}`)
	projected := original
	if err := validatePreparedNativeResponses(projected, "openai/gpt-test"); err != nil {
		t.Fatalf("explicitly gated stream body failed structural validation: %v", err)
	}

	wrongType := []byte(strings.Replace(string(projected), `"stream":true`, `"stream":"true"`, 1))
	if err := validatePreparedNativeResponses(wrongType, "openai/gpt-test"); err == nil {
		t.Fatal("non-boolean stream flag must remain invalid")
	}
}

func TestNativeProjectionBlockIsDeterministicNotTransportOutage(t *testing.T) {
    original := []byte(`{"model":"openai/gpt-test","store":false,"input":"summarize"}`)
    server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
        _ = json.NewEncoder(w).Encode(ResponsesV2Decision{
            Kind: "BLOCK", BaseBodySHA256: digest(original), ReasonCode: "POLICY_DENIED",
        })
    }))
    defer server.Close()
    client := Client{Endpoint: server.URL + "/internal/ace-context/v3/project", AuthToken:"test"}
    _, _, err := client.ProjectNativeResponsesAndApply(context.Background(), ResponsesV2Request{
        RequestID:"r",AttemptGroupID:"r",AgentSessionID:"s",
        WorkspaceID:"w",Provider:"openai",Model:"openai/gpt-test",DataClass:"private",
        DeadlineEpochMs:time.Now().Add(time.Minute).UnixMilli(),
        Body:original,Attestation:validHostAttestation(t,0),
    })
    var denied *ProjectionDeniedError
    if !errors.As(err, &denied) || denied.ReasonCode != "POLICY_DENIED" {
        t.Fatalf("ACE BLOCK must remain typed deterministic denial: %v",err)
    }
}

func TestNoAdditionProjectionRequiresByteExactStatelessBody(t *testing.T) {
    original := []byte(`{"model":"openai/test","store":false,"input":[{"role":"user","content":"summary"}],"opaque":9007199254740993}`)
    decision := ResponsesV2Decision{
        Kind:"PREPARED",ReasonCode:"POLICY_ONLY_PREPARED",
        BaseBodySHA256:digest(original), ProjectedBodySHA256:digest(original),
        BodyBase64:base64.StdEncoding.EncodeToString(original),
        ProjectionReceipt:"test-signed-no-context-receipt",
    }
    applied, err := ApplyNativeResponses(original, decision)
    if err != nil || string(applied) != string(original) { t.Fatalf("exact no-addition failed: %v", err) }

    altered := []byte(`{"model":"openai/test","store":false,"input":[{"role":"user","content":"changed"}],"opaque":9007199254740993}`)
    decision.BodyBase64 = base64.StdEncoding.EncodeToString(altered)
    decision.ProjectedBodySHA256 = digest(altered)
    if _, err := ApplyNativeResponses(original, decision); err == nil {
        t.Fatal("no-addition projection must not mutate any original bytes")
    }
    withoutStore := []byte(`{"model":"openai/test","input":"summary"}`)
    decision = ResponsesV2Decision{
        Kind:"PREPARED",ReasonCode:"POLICY_ONLY_PREPARED",
        BaseBodySHA256:digest(withoutStore), ProjectedBodySHA256:digest(withoutStore),
        BodyBase64:base64.StdEncoding.EncodeToString(withoutStore),
        ProjectionReceipt:"test-signed-no-context-receipt",
    }
    if _, err := ApplyNativeResponses(withoutStore, decision); err == nil {
        t.Fatal("no-addition cannot bypass explicit store:false")
    }
}

func TestNativeResponsesV2ProjectionRejectsOutboundURLBeforeHTTP(t *testing.T) {
	c := Client{Endpoint: "https://example.com/internal/ace-context/v3/project", AuthToken: "token", HTTPClient: &http.Client{Transport: unexpectedRoundTripper{}}}
	_, err := c.ProjectNativeResponses(context.Background(), ResponsesV2Request{})
	if err == nil {
		t.Fatal("must reject nonloopback before any network")
	}
}

func TestPolicyOnlyPreparationUsesNoQueryAndRejectsLegacyDecision(t *testing.T) {
	original := []byte(`{"model":"openai/test","store":false,"input":[{"type":"function_call_output","call_id":"c","output":"native result"}],"opaque":9007199254740993}`)
	for _, responseReason := range []string{"POLICY_ONLY_PREPARED", "VERIFIED_NO_CONTEXT_NEEDED"} {
		t.Run(responseReason, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var envelope map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&envelope); err != nil { t.Error(err); return }
				if string(envelope["projectionMode"]) != `"native_policy_only"` { t.Error("wrong preparation mode") }
				if _, exists := envelope["query"]; exists { t.Error("policy-only request must omit query") }
				_ = json.NewEncoder(w).Encode(ResponsesV2Decision{
					Kind: "PREPARED", ReasonCode: responseReason, BaseBodySHA256: digest(original),
					ProjectedBodySHA256: digest(original), BodyBase64: base64.StdEncoding.EncodeToString(original),
					ProjectionReceipt: "test-receipt",
				})
			}))
			defer server.Close()
			client := Client{Endpoint: server.URL + "/internal/ace-context/v3/project", AuthToken: "test"}
			id := "ace-" + strings.Repeat("a", 32)
			_, body, err := client.ProjectNativeResponsesAndApply(context.Background(), ResponsesV2Request{
				RequestID: id, AttemptGroupID: id, AgentSessionID: "s", WorkspaceID: "w",
				Provider: "openai", Model: "openai/test", DataClass: "private",
				DeadlineEpochMs: time.Now().Add(time.Minute).UnixMilli(), Body: original,
				Attestation: validHostAttestation(t, 0),
			})
			if responseReason == "POLICY_ONLY_PREPARED" {
				if err != nil || string(body) != string(original) { t.Fatalf("policy-only preparation failed: %v", err) }
			} else if err == nil { t.Fatal("legacy receipt reason must not satisfy policy-only mode") }
		})
	}
}
