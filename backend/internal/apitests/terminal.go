package apitests

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

var errUnsafeCurlFlag = errors.New("curl flag not allowed in web terminal (file write/config/script flags are blocked)")

// deniedCurlArgs prevent arbitrary file read/write or config injection on the host.
var deniedCurlFlags = map[string]bool{
	"-o": true, "--output": true, "-O": true, "--remote-name": true,
	"-K": true, "--config": true, "-D": true, "--dump-header": true,
	"--trace": true, "--trace-ascii": true, "--trace-config": true,
	"-c": true, "--cookie-jar": true,
}

// RunCurl executes curl with a strict argv list (never via a shell) and returns
// combined stdout/stderr output for the web terminal.
func (s *Service) RunCurl(ctx context.Context, args []string) (string, error) {
	if len(args) == 0 || len(args) > 80 {
		return "", ErrInvalidInput
	}
	cleaned := make([]string, 0, len(args)+3)
	cleaned = append(cleaned, "--silent", "--show-error", "--location", "--max-time", "20")
	for _, a := range args {
		a = strings.TrimSpace(a)
		if a == "" {
			continue
		}
		flag := a
		if eq := strings.IndexByte(flag, '='); eq > 0 {
			flag = flag[:eq]
		}
		if deniedCurlFlags[flag] {
			return "", errUnsafeCurlFlag
		}
		// Guard shell scripts / telnet / ssh protocols via curl: only http(s) URLs.
		cleaned = append(cleaned, a)
	}
	// Block non-HTTP protocols explicitly by scanning args that look like URLs.
	for _, a := range cleaned {
		lower := strings.ToLower(a)
		if strings.Contains(lower, "://") &&
			!strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
			return "", errors.New("only http:// and https:// URLs are supported")
		}
	}

	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "curl", cleaned...)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	text := out.String()
	const maxOut = 1 << 20
	if len(text) > maxOut {
		text = text[:maxOut] + "\n... (output truncated)"
	}
	if err != nil {
		return text, errors.New("curl exited with error (check flags/URL)")
	}
	return text, nil
}
