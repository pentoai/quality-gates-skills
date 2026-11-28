Import-boundary violations for scripts/test-fixtures.sh. They live outside `src/` so the
clean fixture passes; the test copies each set into `src/` and expects dependency-cruiser to
refuse it (`cycle/` breaks `no-circular`, `layers/` breaks the layer rule once `LAYERS` is
`["^src/ui", "^src/lib"]`).
