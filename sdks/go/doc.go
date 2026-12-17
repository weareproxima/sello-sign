// Package sign is the client of Sello Sign's API (api.sign.sello.tax, or
// your own installation's): it signs and verifies electronic tax documents
// and manages the workspace's organizations, certificates, delegations and
// API keys, with an API key of one workspace and one environment.
//
//	client := sign.NewClient(sign.WithAPIKey(os.Getenv("SELLO_SIGN_API_KEY")))
//	signed, err := client.Signatures.Sign(ctx, "06140101011011", dte)
//
// Every operation takes Options after its arguments, the same ones
// NewClient takes: WithWorkspace, WithTimeout, WithMaxRetries… An error
// Sello Sign answers is an *Error, whose Problem says which one (compare
// its Type with the Problem… constants).
package sign
