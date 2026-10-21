FROM golang:1.26.10-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /catalog ./cmd/catalog
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=build /catalog /catalog
COPY static ./static
EXPOSE 8080
ENTRYPOINT ["/catalog"]
