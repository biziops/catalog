package main

import (
	"github.com/re8ch-business/catalog/internal/catalog"
	"log"
	"net/http"
	"os"
)

func main() {
	static := http.FileServer(http.Dir("static"))
	cfg, err := catalog.ConfigFromEnv()
	if err != nil {
		log.Fatal(err)
	}
	server := catalog.New(cfg, static)
	addr := os.Getenv("LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	log.Printf("catalog listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, server.Handler()))
}
