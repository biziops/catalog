FROM golang:1.26.12-alpine@sha256:4d2cf55d41880773be5cf6ad35fbdd53d3555d44e476a7892594482eac973bbe AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY cmd ./cmd
COPY internal ./internal
COPY openapi ./openapi
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /catalog ./cmd/catalog
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=build /catalog /catalog
COPY static ./static
EXPOSE 8080
ENTRYPOINT ["/catalog"]
