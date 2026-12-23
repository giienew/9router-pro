package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

// Idle-sleep supervisor: first request spawns the upstream command,
// after the idle timeout with zero in flight it is stopped again, and
// /healthz reports asleep without waking it.
func TestSupervisorWakeAndSleep(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()

	up, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", port))
	sc := newSidecar(config{
		upstream:     up,
		maxInflight:  4,
		queueWait:    time.Second,
		nodeCmd:      fmt.Sprintf("python3 -m http.server %d --bind 127.0.0.1", port),
		idleTimeout:  600 * time.Millisecond,
		startTimeout: 10 * time.Second,
	})
	sc.lastActive.Store(time.Now().UnixNano())
	go sc.reapLoop()
	srv := httptest.NewServer(sc)
	defer srv.Close()
	defer sc.stopNode("test end")

	if sc.nodeRunning() {
		t.Fatal("node should start asleep")
	}
	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || sc.nodeRunning() {
		t.Fatalf("healthz must not wake node: %d %s running=%v", resp.StatusCode, body, sc.nodeRunning())
	}

	resp, err = http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("waking request status %d", resp.StatusCode)
	}
	if !sc.nodeRunning() || sc.spawns.Load() != 1 {
		t.Fatalf("node should be running after wake, spawns=%d", sc.spawns.Load())
	}

	deadline := time.Now().Add(5 * time.Second)
	for sc.nodeRunning() && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if sc.nodeRunning() {
		t.Fatal("node should sleep after idle timeout")
	}

	// Second wake spawns again.
	resp, err = http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || sc.spawns.Load() != 2 {
		t.Fatalf("second wake: status %d spawns=%d", resp.StatusCode, sc.spawns.Load())
	}
}
