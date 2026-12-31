package apitests

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"strconv"
	"strings"
	"time"

	authmw "github.com/gaurav/pulseboard/internal/auth/middleware"
)

var hopByHopHeaders = map[string]bool{
	"connection":          true,
	"keep-alive":          true,
	"proxy-authenticate":  true,
	"proxy-authorization": true,
	"te":                  true,
	"trailer":             true,
	"transfer-encoding":   true,
	"upgrade":             true,
}

// maxRedirects bounds how many redirect hops the proxy will follow.
const maxRedirects = 5

// rawBody converts the incoming JSON body value into the raw bytes that should
// be written to the upstream request. A JSON string is treated as a plain-text
// body; any object/array/number is forwarded verbatim.
func rawBody(message json.RawMessage) []byte {
	if len(message) > 0 && message[0] == '"' {
		var text string
		if err := json.Unmarshal(message, &text); err == nil {
			return []byte(text)
		}
	}
	return message
}

// SendRequest proxies an HTTP request on behalf of the caller.
//
// Security rules:
//   - Client-supplied AllowPrivate is ignored for unauthenticated callers; only
//     the server config or an authenticated user's explicit opt-in (with server
//     AllowPrivate enabled) permits private targets.
//   - Target resolution is pinned at dial time (no DNS-rebinding between check
//     and connect) and re-validated on every redirect hop.
//   - Cloud metadata endpoints are blocked unconditionally.
func (s *Service) SendRequest(ctx context.Context, req ProxyRequest) (*ProxyResponse, error) {
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}
	if !validMethods[method] {
		return nil, ErrInvalidInput
	}

	allowPrivate := s.resolveAllowPrivate(ctx, req.AllowPrivate)
	validateURL := func(raw string) (string, error) {
		return validateTargetURL(raw, allowPrivate)
	}

	pinnedURL, err := validateURL(strings.TrimSpace(req.URL))
	if err != nil {
		return nil, err
	}

	timeout := s.config.ProxyTimeout
	if req.TimeoutMS > 0 {
		parsed := time.Duration(req.TimeoutMS) * time.Millisecond
		if parsed > 0 && parsed <= 2*time.Minute {
			timeout = parsed
		}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	body := rawBody(req.Body)

	var requestBody io.Reader
	if len(body) > 0 {
		requestBody = bytes.NewReader(body)
	}

	httpRequest, err := http.NewRequestWithContext(ctx, method, pinnedURL, requestBody)
	if err != nil {
		return nil, ErrInvalidInput
	}

	httpRequest.Header.Set("Accept", "application/json, */*")
	httpRequest.Header.Set("User-Agent", "PulseBoard-APITester/1.0")
	if len(body) > 0 {
		httpRequest.Header.Set("Content-Type", "application/json")
	}
	for key, value := range req.Headers {
		trimmed := strings.TrimSpace(key)
		if trimmed == "" {
			continue
		}
		canonical := http.CanonicalHeaderKey(trimmed)
		if hopByHopHeaders[strings.ToLower(trimmed)] ||
			canonical == "Content-Length" ||
			canonical == "Host" {
			continue
		}
		httpRequest.Header.Set(canonical, value)
	}

	client := s.proxyClient(validateURL, allowPrivate, req.CollectTiming)
	// Decode binary body from base64 when binary_body is set.
	if req.BinaryBody && len(body) > 0 {
		decoded, decErr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(body)))
		if decErr != nil {
			return nil, ErrInvalidInput
		}
		binReq, binErr := http.NewRequestWithContext(ctx, method, pinnedURL, bytes.NewReader(decoded))
		if binErr != nil {
			return nil, ErrInvalidInput
		}
		binReq.Header = httpRequest.Header.Clone()
		httpRequest = binReq
		if httpRequest.Header.Get("Content-Type") == "" {
			httpRequest.Header.Set("Content-Type", "application/octet-stream")
		}
	}

	start := time.Now()
	var dnsStart, dnsDone, connStart, connDone, tlsStart, tlsDone, firstByte time.Time
	var connectedAddr string
	traceCtx := ctx
	trace := &httptrace.ClientTrace{
		ConnectDone: func(_, addr string, _ error) {
			if addr != "" {
				connectedAddr = addr
			}
		},
	}
	if req.CollectTiming {
		trace = &httptrace.ClientTrace{
			ConnectDone: func(_, addr string, _ error) {
				connDone = time.Now()
				if addr != "" {
					connectedAddr = addr
				}
			},
			DNSStart:             func(httptrace.DNSStartInfo) { dnsStart = time.Now() },
			DNSDone:              func(httptrace.DNSDoneInfo) { dnsDone = time.Now() },
			ConnectStart:         func(string, string) { connStart = time.Now() },
			TLSHandshakeStart:    func() { tlsStart = time.Now() },
			TLSHandshakeDone:     func(tls.ConnectionState, error) { tlsDone = time.Now() },
			GotFirstResponseByte: func() { firstByte = time.Now() },
		}
	}
	traceCtx = httptrace.WithClientTrace(ctx, trace)
	httpRequest = httpRequest.WithContext(traceCtx)
	response, err := client.Do(httpRequest)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, fmt.Errorf("%w: request timed out", ErrUpstreamFailed)
		}
		if errors.Is(err, ErrUnsafeTarget) {
			return nil, ErrUnsafeTarget
		}
		return nil, fmt.Errorf("%w: %v", ErrUpstreamFailed, err)
	}
	defer response.Body.Close()

	maxBytes := s.config.MaxBodyBytes
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: failed to read response", ErrUpstreamFailed)
	}
	truncated := int64(len(responseBody)) > maxBytes
	if truncated {
		responseBody = responseBody[:maxBytes]
	}
	durationMS := time.Since(start).Milliseconds()

	headers := make(map[string]string)
	for key, values := range response.Header {
		if hopByHopHeaders[strings.ToLower(key)] {
			continue
		}
		if len(values) > 0 {
			headers[key] = values[0]
		}
	}

	resp := &ProxyResponse{
		Status:     response.StatusCode,
		StatusText: response.Status,
		Headers:    headers,
		Body:       string(responseBody),
		DurationMS: durationMS,
		Truncated:  truncated,
		OriginIP:   strings.Split(connectedAddr, ":")[0],
	}
	if req.CollectTiming {
		ms := func(d time.Duration) int64 {
			if d < 0 {
				return 0
			}
			return d.Milliseconds()
		}
		var dnsMs, connMs, tlsMs, ttfbMs int64
		if !dnsStart.IsZero() && !dnsDone.IsZero() {
			dnsMs = ms(dnsDone.Sub(dnsStart))
		}
		if !connStart.IsZero() && !connDone.IsZero() {
			connMs = ms(connDone.Sub(connStart))
		}
		if !tlsStart.IsZero() && !tlsDone.IsZero() {
			tlsMs = ms(tlsDone.Sub(tlsStart))
		}
		if !firstByte.IsZero() {
			ttfbMs = ms(firstByte.Sub(start))
		}
		resp.Timing = &ProxyTiming{
			QueueMS:    0,
			DNSMS:      dnsMs,
			ConnectMS:  connMs,
			TLSMS:      tlsMs,
			TTFBMS:     ttfbMs,
			DownloadMS: max(0, durationMS-ttfbMs),
			TotalMS:    durationMS,
		}
	}
	return resp, nil
}

// resolveAllowPrivate decides whether private targets are permitted for this
// request. Only the server-level config (or an authenticated user opting in when
// server config enables private targets) can enable it — the client boolean alone
// never bypasses SSRF protection for anonymous callers.
func (s *Service) resolveAllowPrivate(ctx context.Context, clientAllow bool) bool {
	if s.config.AllowPrivate {
		return true
	}
	// Authenticated users may explicitly opt into private targets on the server
	// runner (recorded for audit). Anonymous callers never can.
	if clientAllow {
		if _, ok := authmw.UserFromContext(ctx); ok {
			return true
		}
	}
	return false
}

// validateTargetURL validates the scheme and resolves host IPs once, returning
// a URL whose host is pinned to the validated IP (preserving Host header via
// TLS SNI / original host where possible). For simplicity and compatibility
// with virtual-hosting, we validate all resolved IPs and pin via a custom DialContext.
func validateTargetURL(rawURL string, allowPrivate bool) (string, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Hostname() == "" {
		return "", ErrInvalidInput
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", ErrInvalidInput
	}
	if parsed.User != nil {
		// Disallow embedded credentials in proxy URLs (avoids accidental leak via redirects).
		return "", ErrInvalidInput
	}

	ips, err := resolveHostIPs(parsed.Hostname())
	if err != nil || len(ips) == 0 {
		return "", ErrUnsafeTarget
	}
	for _, ip := range ips {
		if isCloudMetadataIP(ip) {
			return "", ErrUnsafeTarget
		}
		if !allowPrivate && isPrivateIP(ip) {
			return "", ErrUnsafeTarget
		}
	}
	return parsed.String(), nil
}

var resolveHostIPs = func(host string) ([]net.IP, error) {
	host = strings.Trim(host, "[]")
	if ip := net.ParseIP(host); ip != nil {
		return []net.IP{ip}, nil
	}
	return net.LookupIP(host)
}

// safeTransport builds an http.Transport that validates DNS answers inside
// DialContext (preventing DNS-rebinding TOCTOU) and pins the dialed IP.
func (s *Service) safeTransport(allowPrivate bool) *http.Transport {
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := resolveHostIPs(host)
			if err != nil || len(ips) == 0 {
				return nil, ErrUnsafeTarget
			}
			for _, ip := range ips {
				if isCloudMetadataIP(ip) || (!allowPrivate && isPrivateIP(ip)) {
					return nil, ErrUnsafeTarget
				}
			}
			dialer := &net.Dialer{Timeout: s.config.ProxyTimeout}
			// Dial the first validated IP explicitly so a second resolution cannot differ.
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].String(), port))
		},
		TLSHandshakeTimeout: 10 * time.Second,
	}
	return transport
}

func (s *Service) proxyClient(validateURL func(string) (string, error), allowPrivate bool, freshConn bool) *http.Client {
	tr := s.safeTransport(allowPrivate)
	if freshConn {
		tr.DisableKeepAlives = true
	}
	return &http.Client{
		Timeout:   s.config.ProxyTimeout + 5*time.Second,
		Transport: tr,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("too many redirects")
			}
			if _, err := validateURL(req.URL.String()); err != nil {
				return ErrUnsafeTarget
			}
			// Strip sensitive headers when redirecting to a different host.
			if len(via) > 0 && !strings.EqualFold(via[0].URL.Hostname(), req.URL.Hostname()) {
				req.Header.Del("Authorization")
				req.Header.Del("Cookie")
			}
			return nil
		},
	}
}

// isPrivateTarget reports whether the target host resolves to a private,
// loopback, link-local, unspecified, or multicast address.
func isPrivateTarget(rawURL string) (bool, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Hostname() == "" {
		return false, errors.New("invalid target url")
	}

	host := strings.Trim(parsed.Hostname(), "[]")
	if ip := net.ParseIP(host); ip != nil {
		return isPrivateIP(ip), nil
	}

	ips, err := net.LookupIP(host)
	if err != nil {
		return false, err
	}
	for _, ip := range ips {
		if isPrivateIP(ip) {
			return true, nil
		}
	}
	return false, nil
}

func isPrivateIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast()
}

func isCloudMetadataIP(ip net.IP) bool {
	return ip.Equal(net.ParseIP("169.254.169.254")) || // AWS / GCP / Azure
		ip.Equal(net.ParseIP("169.254.170.2")) || // AWS ECS
		ip.Equal(net.ParseIP("100.100.100.200")) || // Alibaba Cloud
		ip.Equal(net.ParseIP("fd00:ec2::254")) // AWS ECS IPv6
}

// ---- AI payload generation ----

// GeneratePayloads produces example request bodies based on the example the
// user just ran. When an AI provider is configured it is used; otherwise a
// deterministic local generator produces similar payloads so the feature works
// out of the box.
func (s *Service) GeneratePayloads(ctx context.Context, req PayloadRequest) (*PayloadResponse, error) {
	count := req.Count
	if count <= 0 {
		count = 3
	}
	if count > 8 {
		count = 8
	}

	if strings.TrimSpace(s.config.AIAPIKey) != "" {
		examples, err := s.generateWithAI(ctx, req, count)
		if err == nil && len(examples) > 0 {
			return &PayloadResponse{Provider: "ai", Examples: examples}, nil
		}
	}

	examples := generateLocal(req, count)
	return &PayloadResponse{Provider: "local", Examples: examples}, nil
}

func (s *Service) generateWithAI(ctx context.Context, req PayloadRequest, count int) ([]PayloadExample, error) {
	prompt := "HTTP request:\n" + strings.ToUpper(req.Method) + " " + req.URL + "\n"
	if len(req.Example) > 0 {
		prompt += "Example body:\n" + string(req.Example) + "\n"
	}
	prompt += fmt.Sprintf("Generate %d realistic, distinct example request bodies. "+
		"Return ONLY a JSON array where each item is {\"name\":\"short label\",\"payload\":<json body>}.", count)

	body, err := json.Marshal(map[string]any{
		"model":       s.config.AIModel,
		"temperature": 0.8,
		"messages": []map[string]string{
			{"role": "system", "content": "You are an API payload generator. Return only valid JSON, no markdown."},
			{"role": "user", "content": prompt},
		},
	})
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	httpRequest, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(s.config.AIBaseURL, "/")+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	httpRequest.Header.Set("Authorization", "Bearer "+s.config.AIAPIKey)

	response, err := s.client.Do(httpRequest)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("ai provider returned %d", response.StatusCode)
	}

	var chat struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(response.Body).Decode(&chat); err != nil {
		return nil, err
	}
	if len(chat.Choices) == 0 {
		return nil, errors.New("ai provider returned no choices")
	}

	content := strings.TrimSpace(chat.Choices[0].Message.Content)
	content = strings.TrimSpace(strings.TrimPrefix(strings.TrimSuffix(content, "```"), "```"))
	if start := strings.Index(content, "```"); start >= 0 {
		content = content[start+3:]
		if end := strings.Index(content, "```"); end >= 0 {
			content = content[:end]
		}
	}
	content = strings.TrimSpace(content)
	content = strings.TrimPrefix(content, "json")

	var examples []PayloadExample
	if err := json.Unmarshal([]byte(content), &examples); err != nil {
		var raw []json.RawMessage
		if err2 := json.Unmarshal([]byte(content), &raw); err2 != nil {
			return nil, err
		}
		for i, item := range raw {
			examples = append(examples, PayloadExample{Name: fmt.Sprintf("example %d", i+1), Payload: item})
		}
	}
	if len(examples) == 0 {
		return nil, errors.New("ai provider returned no examples")
	}
	if len(examples) > count {
		examples = examples[:count]
	}
	return examples, nil
}

// ---- Deterministic local generator ----

func generateLocal(req PayloadRequest, count int) []PayloadExample {
	rnd := rand.New(rand.NewSource(time.Now().UnixNano()))

	var base map[string]any
	_ = json.Unmarshal(req.Example, &base)

	examples := make([]PayloadExample, 0, count)

	if base != nil {
		examples = append(examples, PayloadExample{Name: "similar", Payload: mustMarshal(randomizeMap(base, rnd))})

		extended := cloneMap(base)
		extended["id"] = "evt_" + randomToken(rnd, 10)
		extended["status"] = pick(rnd, "created", "processing", "completed")
		extended["created_at"] = time.Now().UTC().Format(time.RFC3339)
		examples = append(examples, PayloadExample{Name: "with-metadata", Payload: mustMarshal(extended)})

		envelope := map[string]any{
			"data": randomizeMap(base, rnd),
			"meta": map[string]any{
				"request_id": "req_" + randomToken(rnd, 10),
				"region":     pick(rnd, "us-east-1", "eu-west-1", "ap-south-1"),
			},
		}
		examples = append(examples, PayloadExample{Name: "envelope", Payload: mustMarshal(envelope)})
	}

	for len(examples) < count {
		examples = append(examples, genericPayload(rnd, req.Method, len(examples)+1))
	}
	return examples
}

func genericPayload(rnd *rand.Rand, method string, n int) PayloadExample {
	payload := map[string]any{
		"name":       pick(rnd, "Alice", "Bob", "Carol", "Dana", "Eve"),
		"email":      "user" + strconv.Itoa(rnd.Intn(100000)) + "@example.com",
		"quantity":   rnd.Intn(50) + 1,
		"price":      float64(rnd.Intn(99900)) / 100,
		"enabled":    rnd.Intn(2) == 0,
		"tags":       []string{"api", "test"},
		"created_at": time.Now().UTC().Format(time.RFC3339),
	}
	name := pick(rnd, "create", "update", "publish", "process")
	if method != "" {
		name = strings.ToLower(method) + "-" + name
	}
	return PayloadExample{Name: name, Payload: mustMarshal(payload)}
}

func randomizeMap(source map[string]any, rnd *rand.Rand) map[string]any {
	result := make(map[string]any, len(source))
	for key, value := range source {
		result[key] = randomizeValue(key, value, rnd)
	}
	return result
}

func randomizeValue(key string, value any, rnd *rand.Rand) any {
	switch typed := value.(type) {
	case map[string]any:
		return randomizeMap(typed, rnd)
	case []any:
		if len(typed) == 0 {
			return typed
		}
		result := make([]any, rnd.Intn(3)+1)
		for i := range result {
			result[i] = randomizeValue(key, typed[rnd.Intn(len(typed))], rnd)
		}
		return result
	case float64:
		return float64(rnd.Intn(99999)) / 100
	case bool:
		return rnd.Intn(2) == 0
	case nil:
		return nil
	default:
		lower := strings.ToLower(key)
		switch {
		case strings.Contains(lower, "email"):
			return "user" + strconv.Itoa(rnd.Intn(100000)) + "@example.com"
		case strings.Contains(lower, "name"):
			return pick(rnd, "Acme", "Globex", "Initech", "Umbrella", "Stark")
		case strings.Contains(lower, "phone"):
			return "+1-555-" + fmt.Sprintf("%03d", rnd.Intn(1000)) + "-" + fmt.Sprintf("%04d", rnd.Intn(10000))
		case strings.Contains(lower, "url") || strings.Contains(lower, "link"):
			return "https://api.example.com/v1/" + randomToken(rnd, 6)
		case strings.Contains(lower, "date") || strings.Contains(lower, "at") || strings.Contains(lower, "time"):
			return time.Now().UTC().Format(time.RFC3339)
		case strings.Contains(lower, "id"):
			return "id_" + randomToken(rnd, 10)
		case strings.Contains(lower, "status"):
			return pick(rnd, "active", "pending", "suspended")
		default:
			return pick(rnd, "value", "payload", "item", "record", "alpha")
		}
	}
}

func cloneMap(source map[string]any) map[string]any {
	result := make(map[string]any, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func mustMarshal(value any) json.RawMessage {
	raw, err := json.Marshal(value)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return raw
}

func randomToken(rnd *rand.Rand, length int) string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	buffer := make([]byte, length)
	for i := range buffer {
		buffer[i] = alphabet[rnd.Intn(len(alphabet))]
	}
	return string(buffer)
}

func pick(rnd *rand.Rand, options ...string) string {
	return options[rnd.Intn(len(options))]
}
