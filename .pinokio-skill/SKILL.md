---
name: api-ming-layer-studio
description: Decompose an image into transparent PNG layers through Ming Layer Studio's private local API.
version: 4ff9e84
---

# Ming Layer Studio API

## Operations

- Submit multipart form data with `POST /studio/jobs`. Supply the source in the `image` file part or use `example=room-study` for the built-in reference.
- Poll `GET /studio/jobs/{id}` until `state` is `done`, `error` or `interrupted`. An error response includes a readable message.
- Read `GET /studio/health` for the device and process memory counters.

## Runtime Inputs

`layers` is an integer between 1 and 32. `resolution` accepts 512 or 1024. Optional `prompt` accepts free-form split instructions. Alternatively, `plan` accepts one instruction per layer. Optional `seed` controls the noise seed. The room-study reference has six named layers and uses seed 42 in the browser.

## Outputs

A completed job returns ordered PNG URLs in `images` and an archive URL in `zip`. Resolve these against the studio URL. The exported set excludes the leading model composite.
