set working-directory := ".."

# Run the network-free diagnosis benchmark.
bench *args:
    go run ./cmd/bench {{args}}
