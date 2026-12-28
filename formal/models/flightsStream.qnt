// Showing all flights streams planes in a few per animation frame (live-map/flights-stream-in).
//
// Mapping to production code (frontend/src/views/LiveMapView.vue):
//   job        applyJob                      loops     step() closures still scheduled with requestAnimationFrame
//   markers    trafficMarkers (planes drawn)  latest    the list the last applyTraffic was given ([] after clearTraffic)
//   apply      applyTraffic(list)             clear     clearTraffic()
//   frame      one frame of a loop: drops a plane that left or adds or moves a wanted one
// A loop's frame returns at once when its job is no longer applyJob.

module flightsStreamCore {
  // step() returns when `job !== applyJob`.
  const CANCEL_STALE: bool

  pure val hexes = Set(1, 2, 3)
  pure val maxJobs = 3

  type Loop = { job: int, leaving: Set[int], pending: Set[int] }

  var job: int
  var loops: Set[Loop]
  var markers: Set[int]
  var latest: Set[int]

  action init = all {
    job' = 0, loops' = Set(), markers' = Set(), latest' = Set(),
  }

  action apply = {
    nondet wanted = hexes.powerset().oneOf()
    all {
      job < maxJobs,
      job' = job + 1,
      loops' = loops.union(Set({ job: job + 1, leaving: markers.exclude(wanted), pending: wanted })),
      latest' = wanted,
      markers' = markers,
    }
  }

  action clear = all {
    job < maxJobs,
    job' = job + 1,
    markers' = Set(),
    latest' = Set(),
    loops' = loops,
  }

  action frame = {
    nondet l = loops.oneOf()
    all {
      loops.contains(l),
      job' = job,
      latest' = latest,
      if (CANCEL_STALE and l.job != job) all {
        loops' = loops.exclude(Set(l)),
        markers' = markers,
      } else if (l.leaving.size() > 0) {
        nondet h = l.leaving.oneOf()
        all {
          markers' = markers.exclude(Set(h)),
          loops' = loops.exclude(Set(l)).union(Set({ ...l, leaving: l.leaving.exclude(Set(h)) })),
        }
      } else if (l.pending.size() > 0) {
        nondet h = l.pending.oneOf()
        all {
          markers' = markers.union(Set(h)),
          loops' = loops.exclude(Set(l)).union(Set({ ...l, pending: l.pending.exclude(Set(h)) })),
        }
      } else all {
        // The loop's last frame publishes and stops scheduling itself.
        loops' = loops.exclude(Set(l)),
        markers' = markers,
      },
    }
  }

  action step = any { apply, clear, frame }

  // Once the latest list has finished streaming in, the map shows exactly that list: no plane from an
  // earlier list comes back and none that left stays.
  val finishedShowsLatest = loops.forall(l => l.job != job) implies markers == latest
}

module flightsStream {
  import flightsStreamCore(CANCEL_STALE = true).*
}

module flightsStreamNoCancel {
  import flightsStreamCore(CANCEL_STALE = false).*
}
