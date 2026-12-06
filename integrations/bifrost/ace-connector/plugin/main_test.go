//go:build bifrost_plugin

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	connector "github.com/chris-madsen/Mult-agent-AI-Orchestration/integrations/bifrost/ace-connector"
	openaiProvider "github.com/maximhq/bifrost/core/providers/openai"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/valyala/fasthttp"
)

func TestSessionCorrelationFromRequestMatchesBifrostHeaderPrecedence(t *testing.T) {
	req := &schemas.HTTPRequest{Headers: map[string]string{
		"x-bf-session-id": " explicit-session ",
		"session-id":      "harness-session",
	}}
	got, ok := sessionCorrelationFromRequest(req)
	if !ok || got != "explicit-session" {
		t.Fatalf("explicit session must win: got %q ok=%v", got, ok)
	}

	req = &schemas.HTTPRequest{Headers: map[string]string{
		"x-bf-session-id": strings.Repeat("x", schemas.MaxSessionIDLength+1),
		"session-id":      "must-not-be-used",
	}}
	if got, ok := sessionCorrelationFromRequest(req); ok || got != "" {
		t.Fatalf("invalid explicit session must fail closed rather than fall back: got %q ok=%v", got, ok)
	}

	req = &schemas.HTTPRequest{Headers: map[string]string{
		"x-claude-code-session-id": strings.Repeat("x", schemas.MaxSessionIDLength+1),
		"session-id":               "codex-session",
	}}
	got, ok = sessionCorrelationFromRequest(req)
	if !ok || got != "codex-session" {
		t.Fatalf("invalid harness candidate should allow the next supported harness header: got %q ok=%v", got, ok)
	}
}

// Pinned Hermes Codex transport emits the physical child session_id header.
func TestHermesDelegatedSessionsRemainDistinctCorrelationOnly(t *testing.T) {
	body := []byte(`{"model":"test-model","input":"find handler","store":false}`)
	ids := map[string]bool{}
	for _, session := range []string{"hermes-parent", "hermes-child-one", "hermes-child-two"} {
		req := &schemas.HTTPRequest{Headers: map[string]string{
			"session_id": session,
			"x-parent-session-id": "hermes-parent",
		}, Body: body}
		id, actual, _, _, raw, err := requestBoundIdentityForProvider(req, body, "test-model", schemas.OpenAI)
		if err != nil || actual != session || ids[id] {
			t.Fatalf("isolated request/session binding: session=%q actual=%q id=%q err=%v", session, actual, id, err)
		}
		ids[id] = true
		var attestation map[string]any
		if err := json.Unmarshal(raw, &attestation); err != nil || attestation["sessionId"] != session || attestation["hostTranscriptAttested"] != false {
			t.Fatalf("must retain distinct, unattested session correlation: %#v %v", attestation, err)
		}
	}
}

func TestRequestBoundIdentityDoesNotDependOnLaterBifrostContextPopulation(t *testing.T) {
	body := []byte(`{"model":"openai/test-model","input":"find handler","store":false}`)
	req := &schemas.HTTPRequest{Headers: map[string]string{"session-id": "codex-session"}, Body: body}
	firstID, sessionID, provider, normalizedModel, rawAttestation, err := requestBoundIdentity(req, body, "openai/test-model")
	if err != nil {
		t.Fatalf("requestBoundIdentity: %v", err)
	}
	secondID, _, _, _, _, err := requestBoundIdentity(req, body, "openai/test-model")
	if err != nil {
		t.Fatalf("second requestBoundIdentity: %v", err)
	}
	if firstID == secondID || !strings.HasPrefix(firstID, "ace-") || len(firstID) != len("ace-")+32 {
		t.Fatalf("physical request IDs must be fresh 128-bit ACE identities: first=%q second=%q", firstID, secondID)
	}
	if sessionID != "codex-session" || provider != "openai" || normalizedModel == "" {
		t.Fatalf("unexpected binding: session=%q provider=%q model=%q", sessionID, provider, normalizedModel)
	}

	var attestation map[string]any
	if err := json.Unmarshal(rawAttestation, &attestation); err != nil {
		t.Fatalf("decode attestation: %v", err)
	}
	if attestation["sessionId"] != sessionID || attestation["hostTranscriptAttested"] != false || attestation["hostCompactionEpoch"] != "unknown" {
		t.Fatalf("unexpected lower-assurance attestation: %#v", attestation)
	}
	if attestation["providerManagedHistoryCapability"] != "unknown" {
		t.Fatalf("unattested Bifröst ingress must not claim visible provider history: %#v", attestation)
	}
	if attestation["durableActiveTranscriptRevision"] != "unattested:"+firstID {
		t.Fatalf("attestation must bind the minted physical request ID: %#v", attestation)
	}
}

func TestResponsesOnlyQuarantineBlocksEveryUnsupportedGenerationRoute(t *testing.T) {
	cases := []struct {
		path   string
		status int
	}{
		{"/v1/responses", 404},
		{"/v1/unsupported", 404},
		{"/openai/unsupported", 404},
		{"/unsupported", 404},
	}
	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			resp, err := HTTPTransportPreHook(nil, &schemas.HTTPRequest{Method: "POST", Path: tc.path, Body: []byte(`{"model":"openai/test","input":"text"}`)})
			if err != nil || resp == nil || resp.StatusCode != tc.status {
				t.Fatalf("expected fail-closed status %d, got %#v / %v", tc.status, resp, err)
			}
		})
	}
	allow, err := HTTPTransportPreHook(nil, &schemas.HTTPRequest{Method: "GET", Path: "/v1/models"})
	if err != nil || allow != nil {
		t.Fatalf("non-generation model catalog should remain available: %#v / %v", allow, err)
	}
}

func TestPreLLMHookCannotForwardWithoutCertifiedNativeResponses(t *testing.T) {
	_, short, err := PreLLMHook(nil, &schemas.BifrostRequest{})
	if err != nil || short == nil || short.Error == nil || short.Error.AllowFallbacks == nil || *short.Error.AllowFallbacks {
		t.Fatalf("uncertified provider dispatch must be short-circuited without fallback: %#v / %v", short, err)
	}
}

func startFinalWireMockProvider(t *testing.T) (string, string, *tls.Config, <-chan []byte, <-chan error, *atomic.Int32) {
	t.Helper()
	certificateServer := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	serverCertificate := certificateServer.TLS.Certificates[0]
	trustedCertificate := certificateServer.Certificate()
	certificateServer.Close()
	trustedRoots := x509.NewCertPool()
	trustedRoots.AddCert(trustedCertificate)

	tcpListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen for local mock provider: %v", err)
	}
	tlsListener := tls.NewListener(tcpListener, &tls.Config{
		Certificates: []tls.Certificate{serverCertificate},
		MinVersion:   tls.VersionTLS12,
	})
	t.Cleanup(func() { _ = tlsListener.Close() })
	serializedRequests := make(chan []byte, 1)
	providerErrors := make(chan error, 1)
	dials := &atomic.Int32{}
	go func() {
		connection, acceptErr := tlsListener.Accept()
		if acceptErr != nil {
			return
		}
		defer connection.Close()
		tlsConnection, ok := connection.(*tls.Conn)
		if !ok {
			providerErrors <- fmt.Errorf("mock provider accepted unexpected connection type %T", connection)
			return
		}
		if handshakeErr := tlsConnection.Handshake(); handshakeErr != nil {
			providerErrors <- handshakeErr
			return
		}
		wire, captureErr := readSerializedHTTPMessage(bufio.NewReader(tlsConnection))
		if captureErr != nil {
			providerErrors <- captureErr
			return
		}
		serializedRequests <- wire
		_, responseErr := io.WriteString(tlsConnection,
			"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nX-Request-ID: mock-responses-ack-1\r\nConnection: close\r\n\r\n{}")
		if responseErr != nil {
			providerErrors <- responseErr
		}
	}()

	address := tcpListener.Addr().String()
	return "https://" + address + "/v1/responses", address,
		&tls.Config{RootCAs: trustedRoots, MinVersion: tls.VersionTLS12},
		serializedRequests, providerErrors, dials
}

func readSerializedHTTPMessage(reader *bufio.Reader) ([]byte, error) {
	var wire bytes.Buffer
	contentLength := -1
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}
		wire.WriteString(line)
		if line == "\r\n" {
			break
		}
		name, value, ok := strings.Cut(line, ":")
		if ok && strings.EqualFold(strings.TrimSpace(name), "content-length") {
			contentLength, err = strconv.Atoi(strings.TrimSpace(value))
			if err != nil || contentLength < 0 {
				return nil, fmt.Errorf("invalid mock provider content length %q", value)
			}
		}
	}
	if contentLength < 0 {
		return nil, fmt.Errorf("serialized provider request omitted Content-Length")
	}
	body := make([]byte, contentLength)
	if _, err := io.ReadFull(reader, body); err != nil {
		return nil, err
	}
	wire.Write(body)
	return wire.Bytes(), nil
}

func TestBifrostOpenAIResponsesSerializerPreservesPreparedRequestSemantics(t *testing.T) {
	model := "gpt-5.6-sol"
	prepared := []byte(`{"model":"gpt-5.6-sol","store":false,"stream":false,"input":[{"role":"developer","content":"[ACE verified context]\nverified source\n[/ACE verified context]"},{"role":"user","content":"find entrypoint"}]}`)
	var request schemas.BifrostResponsesRequest
	if err := json.Unmarshal(prepared, &request); err != nil {
		t.Fatalf("decode prepared Responses request: %v", err)
	}
	request.Provider = schemas.OpenAI
	request.Model = model
	request.Params = &schemas.ResponsesParameters{Store: schemas.Ptr(false)}
	ctx := schemas.NewBifrostContext(context.Background(), schemas.NoDeadline)
	defer ctx.Cancel()
	providerRequest := openaiProvider.ToOpenAIResponsesRequest(ctx, &request)
	if providerRequest == nil {
		t.Fatal("Bifrost OpenAI Responses converter returned nil")
	}
	wire, err := providerRequest.MarshalJSON()
	if err != nil {
		t.Fatalf("marshal pinned OpenAI Responses request: %v", err)
	}
	preparedSemantic, err := connector.SemanticBodySHA256(prepared)
	if err != nil {
		t.Fatal(err)
	}
	wireSemantic, err := connector.SemanticBodySHA256(wire)
	if err != nil {
		t.Fatal(err)
	}
	if preparedSemantic != wireSemantic {
		t.Fatalf("pinned Bifrost OpenAI converter changed prepared semantics: %s", wire)
	}
}

func TestNativeResponsesIngressWithoutContextOrWorkspaceNeverSends(t *testing.T) {
	request := &schemas.HTTPRequest{
		Method: "POST", Path: chatGPTResponsesIngress,
		Body:    []byte(`{"model":"gpt-test","input":"find handler","store":false}`),
		Headers: map[string]string{"session-id": "test-session"},
	}
	previousWorkspace := defaultWorkspaceID
	defaultWorkspaceID = "test-workspace"
	defer func() { defaultWorkspaceID = previousWorkspace }()
	resp, err := HTTPTransportPreHook(nil, request)
	if err != nil || resp == nil || resp.StatusCode != 503 {
		t.Fatalf("missing live transport context must be denied: %+v %v", resp, err)
	}
	_, stop, err := PreLLMHook(nil, &schemas.BifrostRequest{ResponsesRequest: &schemas.BifrostResponsesRequest{Model: "gpt-test"}})
	if err != nil || stop == nil || stop.Error == nil || stop.Error.AllowFallbacks == nil || *stop.Error.AllowFallbacks {
		t.Fatal("no provider dispatch or fallback permitted before physical-send certification")
	}
}

func TestSingleWorkspaceRejectsCallerWorkspaceSelection(t *testing.T) {
	before := defaultWorkspaceID
	defaultWorkspaceID = "workspace-isolated"
	t.Cleanup(func() { defaultWorkspaceID = before })
	cases := []struct {
		header string
		want   bool
	}{
		{"", true},
		{"workspace-isolated", true},
		{"workspace-other", false},
	}
	for _, tc := range cases {
		req := &schemas.HTTPRequest{Headers: map[string]string{"x-ace-workspace-id": tc.header}}
		if got := singleWorkspaceAllowed(req); got != tc.want {
			t.Fatalf("workspace header %q accepted=%v want=%v", tc.header, got, tc.want)
		}
	}
	if singleWorkspaceAllowed(nil) {
		t.Fatal("missing ingress must not select a workspace")
	}
}

func TestSignedHermesWorkspaceSelectionDoesNotFallBack(t *testing.T) {
	oldWorkspace, oldKey := defaultWorkspaceID, workspaceRoutingKey
	defaultWorkspaceID, workspaceRoutingKey = "primary-workspace", []byte(strings.Repeat("x", 32))
	t.Cleanup(func() { defaultWorkspaceID, workspaceRoutingKey = oldWorkspace, oldKey })
	now := time.Unix(1_800_000_000, 0)
	expiry := strconv.FormatInt(now.Add(time.Minute).Unix(), 10)
	session := "hermes-session-1"
	makeRequest := func(selector string, signedSelector string, signedExpiry string) *schemas.HTTPRequest {
		mac := hmac.New(sha256.New, workspaceRoutingKey)
		_, _ = mac.Write([]byte("ace-hermes-worktree-v1\n" + signedSelector + "\n" + session + "\n" + signedExpiry))
		return &schemas.HTTPRequest{Headers: map[string]string{
			workspaceSelectorHeader: selector, "x-bf-session-id": session,
			workspaceProofHeader: "v1:" + signedExpiry + ":" + hex.EncodeToString(mac.Sum(nil)),
		}}
	}
	for _, selector := range []string{"root", "hermes-worktree:.worktrees/subagent-one", "hermes-worktree:.worktrees/subagent-two"} {
		req := makeRequest(selector, selector, expiry)
		want := selector
		if selector == "root" {
			want = defaultWorkspaceID
		}
		got, ok := workspaceForRequest(req, now)
		if !ok || got != want || req.CaseInsensitiveHeaderLookup(workspaceProofHeader) != "" ||
			req.CaseInsensitiveHeaderLookup(workspaceSelectorHeader) != "" {
			t.Fatalf("signed workspace %q did not bind or strip gateway headers", selector)
		}
	}
	// A correctly signed request from an old deployment must not be interpreted
	// relative to the newly selected primary root, even if the ID was reused.
	master := []byte(strings.Repeat("x", 32))
	workspaceRoutingKey = scopedWorkspaceRoutingKey(master, defaultWorkspaceID, "/old/repo")
	staleRoot := makeRequest("root", "root", expiry)
	staleChild := makeRequest("hermes-worktree:.worktrees/subagent-one", "hermes-worktree:.worktrees/subagent-one", expiry)
	workspaceRoutingKey = scopedWorkspaceRoutingKey(master, defaultWorkspaceID, "/new/repo")
	for _, stale := range []*schemas.HTTPRequest{staleRoot, staleChild} {
		if _, ok := workspaceForRequest(stale, now); ok {
			t.Fatal("request signed for another primary root was accepted")
		}
	}
	staleID := makeRequest("root", "root", expiry)
	workspaceRoutingKey = scopedWorkspaceRoutingKey(master, "other-workspace", "/new/repo")
	if _, ok := workspaceForRequest(staleID, now); ok {
		t.Fatal("request signed for another primary workspace ID was accepted")
	}
	if got, ok := workspaceForRequest(makeRequest("root", "root", expiry), now); !ok || got != defaultWorkspaceID {
		t.Fatal("current deployment proof was rejected")
	}
	for _, req := range []*schemas.HTTPRequest{
		{Headers: map[string]string{"x-bf-session-id": session}},
		makeRequest("root", "hermes-worktree:.worktrees/subagent-one", expiry),
		makeRequest("hermes-worktree:../outside", "hermes-worktree:../outside", expiry),
		makeRequest("root", "root", strconv.FormatInt(now.Add(-time.Second).Unix(), 10)),
	} {
		if _, ok := workspaceForRequest(req, now); ok {
			t.Fatal("untrusted workspace selection was accepted")
		}
	}
	req := makeRequest("root", "root", expiry)
	req.Headers["X-Bf-Session-Id"] = "other"
	if _, ok := workspaceForRequest(req, now); ok {
		t.Fatal("ambiguous correlation header was accepted")
	}
}

func TestInitRejectsMissingBifrostBuildProvenance(t *testing.T) {
	previousACE, previousBifrost := aceSourceCommit, aceBifrostCommit
	t.Cleanup(func() {
		aceSourceCommit, aceBifrostCommit = previousACE, previousBifrost
	})
	aceSourceCommit = strings.Repeat("a", 40)
	aceBifrostCommit = "unknown"
	if err := Init(nil); err == nil || !strings.Contains(err.Error(), "Bifröst source commit provenance is unavailable") {
		t.Fatalf("missing Bifröst build provenance must fail before any provider dispatch: %v", err)
	}
}



func TestInitValidatesContextV3URLAndRejectsStaleConfigAtStartup(t *testing.T) {
	originalACE, originalBifrost := aceSourceCommit, aceBifrostCommit
	originalClient, originalWorkspace := projectionClient, defaultWorkspaceID
	t.Cleanup(func() {
		aceSourceCommit, aceBifrostCommit = originalACE, originalBifrost
		projectionClient, defaultWorkspaceID = originalClient, originalWorkspace
	})
	aceSourceCommit, aceBifrostCommit = strings.Repeat("a", 40), strings.Repeat("b", 40)
	t.Setenv("ACE_CONTEXT_RPC_URL", "http://127.0.0.1:8765/internal/ace-context/v3/project")
	t.Setenv("ACE_CONTEXT_RPC_TOKEN", "test-local-secret")
	t.Setenv("ACE_BIFROST_TENANCY_MODE", "single-workspace")
	t.Setenv("ACE_BIFROST_WORKSPACE_ID", "test-workspace")
	if err := Init(map[string]any{"responses_projection_url": "http://127.0.0.1:8765/internal/ace" + "-gateway/v2/project"}); err == nil {
		t.Fatal("obsolete configuration key must fail closed even when the environment URL is valid")
	}
	for _, url := range []string{
		"http://127.0.0.1:8765/internal/ace" + "-gateway/v2/project",
		"https://example.com/internal/ace-context/v3/project",
		"http://127.0.0.1:8765/internal/ace-context/v3/project?bad=1",
	} {
		if err := Init(map[string]any{"context_rpc_url": url}); err == nil {
			t.Fatalf("plugin must reject incompatible endpoint %q at startup", url)
		}
	}
	if err := Init(map[string]any{"context_rpc_url": "http://127.0.0.1:8765/internal/ace-context/v3/project"}); err != nil {
		t.Fatalf("valid co-located ACE v3 sidecar must be accepted: %v", err)
	}
	for _, mode := range []any{"bifrost_hook", "native_policy_only", true} {
		if err := Init(map[string]any{"preparation_mode": mode}); err == nil {
			t.Fatal("retired selectable preparation mode must fail at startup")
		}
	}
}

func TestChatGPTSubscriptionPassthroughUsesExistingNativePluginAndTerminalGuard(t *testing.T) {
	model := "gpt-5.6-sol"
	original := []byte(`{"model":"gpt-5.6-sol","store":false,"stream":false,"prompt_cache_key":"synthetic-session-cache-key","instructions":"stable system instructions","tools":[{"type":"function","name":"search_graph","parameters":{"type":"object"}},{"type":"function","name":"read","parameters":{"type":"object"}}],"opaque":9007199254740993,"input":[{"role":"user","content":"first turn with native hook guidance"},{"type":"reasoning","id":"r1","encrypted_content":"opaque"},{"type":"function_call","call_id":"c1","name":"read","arguments":"{}"},{"type":"function_call_output","call_id":"c1","output":[{"type":"input_text","text":"native output"}]},{"role":"user","content":"next turn with changed hook guidance"}]}`)
	projected := original
	var calls atomic.Int32
	var preparations atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local-connector-secret" {
			t.Errorf("internal ACE connection lost its connector authentication")
		}
		switch r.URL.Path {
		case "/internal/ace-context/v3/project":
			preparations.Add(1)
			var request struct {
				Provider   string `json:"provider"`
				Model      string `json:"model"`
				BodyBase64 string `json:"bodyBase64"`
				Mode       string `json:"projectionMode"`
				Query      json.RawMessage `json:"query"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Errorf("decode projection: %v", err)
			}
			if request.Mode != "native_policy_only" || request.Query != nil {
				t.Error("preparation mode or query differs from selected local mode")
			}
			body, err := base64.StdEncoding.DecodeString(request.BodyBase64)
			if err != nil || request.Provider != "openai" || request.Model != model || !bytes.Equal(body, original) {
				t.Errorf("Codex body/model changed before projection: provider=%q model=%q body=%s err=%v", request.Provider, request.Model, body, err)
			}
			_ = json.NewEncoder(w).Encode(connector.ResponsesV2Decision{
				Kind: "PREPARED", BaseBodySHA256: sha256Hex(body),
				ProjectedBodySHA256: sha256Hex(projected),
				BodyBase64: base64.StdEncoding.EncodeToString(projected),
				ProjectionReceipt: "synthetic-signed-receipt", ReasonCode: "POLICY_ONLY_PREPARED",
			})
		case "/internal/ace-context/v3/authorize-attempt":
			var attempt connector.PhysicalSendV2Request
			if err := json.NewDecoder(r.Body).Decode(&attempt); err != nil {
				t.Errorf("decode physical attempt: %v", err)
			}
			if attempt.Provider != "openai" || attempt.Model != model ||
				attempt.Destination != chatGPTProviderOrigin+chatGPTResponsesPath ||
				attempt.BodySHA256 != sha256Hex(projected) || !bytes.Equal(attempt.Body, projected) {
				_ = json.NewEncoder(w).Encode(connector.PhysicalSendV2Decision{
					Kind: "BLOCK", AttemptID: attempt.AttemptID, BodySHA256: attempt.BodySHA256,
					ReasonCode: "SUBSCRIPTION_BOUNDARY_CHANGED",
				})
				return
			}
			calls.Add(1)
			_ = json.NewEncoder(w).Encode(connector.PhysicalSendV2Decision{
				Kind: "ALLOW", AttemptID: attempt.AttemptID, BodySHA256: attempt.BodySHA256,
				Provider: attempt.Provider, Model: attempt.Model,
				Destination: attempt.Destination, ReasonCode: "AUTHORIZED",
			})
		default:
			t.Errorf("unexpected local ACE endpoint: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	oldClient, oldWorkspace := projectionClient, defaultWorkspaceID
	projectionClient = connector.Client{
		Endpoint: server.URL + "/internal/ace-context/v3/project",
		AuthToken: "local-connector-secret", MaxBodyBytes: connector.DefaultMaxBodyBytes,
	}
	defaultWorkspaceID = "single-workspace"
	t.Cleanup(func() { projectionClient, defaultWorkspaceID = oldClient, oldWorkspace })

	ctx := schemas.NewBifrostContext(context.Background(), time.Now().Add(30*time.Second))
	defer ctx.Cancel()
	request := &schemas.HTTPRequest{
		Method: http.MethodPost, Path: chatGPTResponsesIngress,
		Headers: map[string]string{
			"authorization": "Bearer synthetic-oauth-not-a-real-token",
			"x-bf-vk": "synthetic-bifrost-vk", "session-id": "hermes-session",
		}, Query: map[string]string{}, Body: append([]byte(nil), original...),
	}
	response, err := HTTPTransportPreHook(ctx, request)
	if err != nil || response != nil {
		t.Fatalf("ChatGPT subscription projection failed: response=%+v error=%v", response, err)
	}
	if !bytes.Equal(request.Body, projected) || len(request.Query) != 0 {
		t.Fatalf("ChatGPT passthrough must preserve the bare model, query and exact projected body: body=%s query=%v", request.Body, request.Query)
	}
	if request.CaseInsensitiveHeaderLookup("authorization") != "Bearer synthetic-oauth-not-a-real-token" {
		t.Fatal("ACE must never replace Hermes's ChatGPT subscription bearer")
	}
	passthrough := &schemas.BifrostPassthroughRequest{
		Method: http.MethodPost, Path: chatGPTResponsesPath,
		UpstreamURL: chatGPTProviderOrigin, Provider: schemas.OpenAI,
		BaseProvider: schemas.OpenAI, Model: model, Body: request.Body,
	}
	forwarded, stop, err := PreLLMHook(ctx, &schemas.BifrostRequest{PassthroughRequest: passthrough})
	if err != nil || stop != nil || forwarded == nil {
		t.Fatalf("native Bifröst ChatGPT passthrough should use bound ACE context: stop=%+v err=%v", stop, err)
	}
	for _, candidate := range []schemas.BifrostPassthroughRequest{
		{Method: http.MethodPost, Path: chatGPTResponsesPath, UpstreamURL: "https://api.openai.com", Provider: schemas.OpenAI, BaseProvider: schemas.OpenAI, Model: model},
		{Method: http.MethodPost, Path: "/v1/responses", UpstreamURL: chatGPTProviderOrigin, Provider: schemas.OpenAI, BaseProvider: schemas.OpenAI, Model: model},
		{Method: http.MethodPost, Path: chatGPTResponsesPath, UpstreamURL: chatGPTProviderOrigin, Provider: schemas.Anthropic, BaseProvider: schemas.OpenAI, Model: model},
		{Method: http.MethodPost, Path: chatGPTResponsesPath, UpstreamURL: chatGPTProviderOrigin, Provider: schemas.OpenAI, BaseProvider: schemas.OpenAI, Model: "different-model"},
	} {
		_, blocked, err := PreLLMHook(ctx, &schemas.BifrostRequest{PassthroughRequest: &candidate})
		if err != nil || blocked == nil || blocked.Error == nil ||
			blocked.Error.AllowFallbacks == nil || *blocked.Error.AllowFallbacks {
			t.Fatalf("changed Bifröst subscription route/fallback must fail without provider egress: %+v %v", candidate, err)
		}
	}
	unprepared := schemas.NewBifrostContext(context.Background(), time.Now().Add(5*time.Second))
	defer unprepared.Cancel()
	if _, blocked, _ := PreLLMHook(unprepared, &schemas.BifrostRequest{PassthroughRequest: passthrough}); blocked == nil {
		t.Fatal("unprepared ChatGPT passthrough may not skip ACE context")
	}
	if !ctx.SetPhysicalSendRoute(schemas.PhysicalSendRoute{Provider: schemas.OpenAI, Model: model}) {
		t.Fatal("pinned Bifröst terminal route identity was not installed")
	}
	mockURL, mockAddress, tlsClient, serialized, errorsFromProvider, dials := startFinalWireMockProvider(t)
	_ = mockURL // Dial to the local TLS simulator while keeping the *real* Codex request URI.
	tlsClient.ServerName = "127.0.0.1"
	client := &fasthttp.Client{
		TLSConfig: tlsClient,
		Dial: func(string) (net.Conn, error) {
			dials.Add(1)
			return net.Dial("tcp", mockAddress)
		},
		ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second,
		Transport: providerUtils.NewContextTransport(),
	}
	defer client.CloseIdleConnections()
	wireRequest := fasthttp.AcquireRequest()
	wireResponse := fasthttp.AcquireResponse()
	defer fasthttp.ReleaseRequest(wireRequest)
	defer fasthttp.ReleaseResponse(wireResponse)
	wireRequest.SetRequestURI(chatGPTProviderOrigin + chatGPTResponsesPath)
	wireRequest.Header.SetMethod(http.MethodPost)
	wireRequest.Header.SetContentType("application/json")
	wireRequest.Header.Set("Authorization", "Bearer synthetic-oauth-not-a-real-token")
	wireRequest.SetBody(projected)
	_, sendErr, wait := providerUtils.MakeRequestWithContext(ctx, client, wireRequest, wireResponse)
	wait()
	if sendErr != nil || wireResponse.StatusCode() != http.StatusOK || calls.Load() != 1 {
		t.Fatalf("guarded native Codex passthrough did not receive local correlated acknowledgement: err=%+v status=%d authorizationCalls=%d", sendErr, wireResponse.StatusCode(), calls.Load())
	}
	select {
	case raw := <-serialized:
		if !bytes.HasPrefix(raw, []byte("POST /backend-api/codex/responses HTTP/1.1\r\n")) ||
			!bytes.Contains(raw, []byte("Bearer synthetic-oauth-not-a-real-token")) ||
			!bytes.HasSuffix(raw, projected) {
			t.Fatalf("native subscription request was rewritten or lost caller's bearer: sha=%s", sha256Hex(raw))
		}
	case providerErr := <-errorsFromProvider:
		t.Fatalf("local mock TLS provider failed: %v", providerErr)
	case <-time.After(5 * time.Second):
		t.Fatal("guarded subscription request did not reach the local mock TLS provider")
	}
	if dials.Load() != 1 || preparations.Load() != 1 {
		t.Fatalf("expected one preparation and one allowed physical send, got %d/%d", preparations.Load(), dials.Load())
	}
	{
		guard, _ := ctx.PhysicalSendGuard()
		changed := bytes.Replace(original, []byte("native output"), []byte("changed output"), 1)
		attempt := schemas.PhysicalSendAttempt{
			AttemptID: "bf-attempt-" + strings.Repeat("a", 32), Provider: schemas.OpenAI, Model: model,
			Method: http.MethodPost, Destination: chatGPTProviderOrigin + chatGPTResponsesPath,
			Body: changed, BodySHA256: sha256Hex(changed),
		}
		if err := guard.Authorize(ctx, attempt); err == nil {
			t.Fatal("later mutation must not pass policy-only physical-send guard")
		}
		if calls.Load() != 1 || preparations.Load() != 1 {
			t.Fatal("mutation triggered another preparation or authorized attempt")
		}
	}
}

func TestChatGPTSubscriptionIngressRequiresExactNativeRoute(t *testing.T) {
	for _, tc := range []struct {
		method string
		path   string
		status int
	}{
		{http.MethodGet, chatGPTModelsIngress, 0},
		{http.MethodPost, chatGPTModelsIngress, 405},
		{http.MethodGet, chatGPTResponsesIngress, 405},
		{http.MethodPost, "/chatgpt_passthrough/v1/chat/completions", 404},
		{http.MethodPost, "/openai_passthrough/backend-api/codex/responses", 404},
	} {
		response, err := HTTPTransportPreHook(nil, &schemas.HTTPRequest{Method: tc.method, Path: tc.path})
		if err != nil || (tc.status == 0 && response != nil) || (tc.status != 0 && (response == nil || response.StatusCode != tc.status)) {
			t.Fatalf("route %s %s: got response=%+v err=%v, expected %d", tc.method, tc.path, response, err, tc.status)
		}
	}
	request := &schemas.HTTPRequest{Method: http.MethodPost, Path: chatGPTResponsesIngress}
	body := []byte(`{"model":"gpt-5.6-sol","input":"find code","store":false}`)
	_, session, provider, model, _, err := requestBoundIdentityForProvider(request, body, "gpt-5.6-sol", schemas.OpenAI)
	if err != nil || provider != "openai" || model != "gpt-5.6-sol" || !strings.HasPrefix(session, "unattested-ace-") {
		t.Fatalf("bare Codex model and absent session must be supported without invented stable identity: provider=%q model=%q session=%q err=%v", provider, model, session, err)
	}
	if _, _, _, _, _, err := requestBoundIdentityForProvider(request, body, "anthropic/claude", schemas.OpenAI); err == nil {
		t.Fatal("ChatGPT subscription model may not silently select an alternative provider")
	}
}
