package main

import (
	"context"
	"net"
	"sync"
	"time"
)

// dnsCacheDialer caches resolved IPs for the upstream host for a short
// TTL so a hostname upstream (https Node, or the Kryzen supply host in
// the sibling proxy) does not pay a resolver round-trip per new
// connection. IP-literal hosts (the normal loopback upstream) bypass
// it entirely. A failed dial invalidates the entry and retries once
// with a fresh lookup, so a changed DNS answer self-heals.
type dnsCacheDialer struct {
	dialer   *net.Dialer
	resolver *net.Resolver
	ttl      time.Duration

	mu    sync.Mutex
	cache map[string]dnsEntry
}

type dnsEntry struct {
	ips []net.IP
	exp time.Time
}

func newDNSCacheDialer(d *net.Dialer) *dnsCacheDialer {
	return &dnsCacheDialer{
		dialer:   d,
		resolver: net.DefaultResolver,
		ttl:      30 * time.Second,
		cache:    make(map[string]dnsEntry),
	}
}

func (d *dnsCacheDialer) lookup(ctx context.Context, host string) ([]net.IP, error) {
	d.mu.Lock()
	if e, ok := d.cache[host]; ok && time.Now().Before(e.exp) && len(e.ips) > 0 {
		ips := e.ips
		d.mu.Unlock()
		return ips, nil
	}
	d.mu.Unlock()
	addrs, err := d.resolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	ips := make([]net.IP, 0, len(addrs))
	for _, a := range addrs {
		ips = append(ips, a.IP)
	}
	d.mu.Lock()
	d.cache[host] = dnsEntry{ips: ips, exp: time.Now().Add(d.ttl)}
	d.mu.Unlock()
	return ips, nil
}

func (d *dnsCacheDialer) invalidate(host string) {
	d.mu.Lock()
	delete(d.cache, host)
	d.mu.Unlock()
}

func (d *dnsCacheDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || net.ParseIP(host) != nil {
		return d.dialer.DialContext(ctx, network, addr)
	}
	for attempt := 0; attempt < 2; attempt++ {
		ips, err := d.lookup(ctx, host)
		if err != nil {
			return d.dialer.DialContext(ctx, network, addr)
		}
		var lastErr error
		for _, ip := range ips {
			conn, err := d.dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
		}
		d.invalidate(host)
		if attempt == 1 {
			return nil, lastErr
		}
	}
	return d.dialer.DialContext(ctx, network, addr)
}
