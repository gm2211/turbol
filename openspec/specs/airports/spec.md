# airports Specification

## Purpose

Airports.

## Requirements

### Requirement: Search airports

Searching by name, code or keyword returns matching airports with their location, large airports
first, up to the requested limit.

Legacy id: `search-airports`

- Implementation: backend/src/main/scala/com/gm2211/turbol/storage/stores/AirportsStore.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/AirportsEndpoint.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/AirportsSearchTest.scala
- Formal: none (a single read-only database query)
- Verify: test airports/search-airports:
