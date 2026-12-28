// Publishing and re-checking a forecast (GTG or GFS) cycle, including a download cut off part way.
//
// Model -> code (backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceDataUpdater.scala):
//   latest           NomadsClient.latestCompleteGtgCycle / latestCompleteGfsCycle: the newest cycle upstream
//   served, hours    TurbulenceStore.current.forecast (or .global): the cycle held and which of its hours
//   complete         completeForecast / completeGlobal: the newest cycle held in full
//   poll             refreshForecast / refreshGlobal: the `stale` test
//   fetchHour        one step of the hours loop: `served(...)` reuse, then the hour-by-hour publish guard
//   finish           store.setForecast(frames) and completeForecast.set
//   giveUp           an exception out of the loop (the poll logs it and tries again later)
//
// TRACK_COMPLETE = false is the earlier code, which took the cycle in the store to be a whole one: a first cycle cut
// off part way was then never finished. GUARD = false publishes hour by hour over a whole cycle.
module cycleRefreshBase {
  const TRACK_COMPLETE: bool
  const GUARD: bool

  pure val HOURS = Set(1, 2, 3)
  pure val MAX_CYCLE = 2
  pure val REFRESH_EVERY = 2

  var latest: int
  var served: int        // -1: nothing
  var hours: Set[int]
  var complete: int      // -1: none
  var job: int           // the cycle being fetched, -1 when idle
  var got: Set[int]      // hours this attempt has in hand

  pure def stale(cycle: int, held: int): bool = held == -1 or cycle >= held + REFRESH_EVERY

  val heldForStale = if (TRACK_COMPLETE) complete else served

  action init = all {
    latest' = 0,
    served' = -1,
    hours' = Set(),
    complete' = -1,
    job' = -1,
    got' = Set(),
  }

  action newCycle = all {
    latest < MAX_CYCLE,
    latest' = latest + 1,
    served' = served, hours' = hours, complete' = complete, job' = job, got' = got,
  }

  action poll = all {
    job == -1,
    stale(latest, heldForStale),
    job' = latest,
    got' = Set(),
    latest' = latest, served' = served, hours' = hours, complete' = complete,
  }

  action fetchHour = {
    nondet h = HOURS.exclude(got).oneOf()
    val reused = served == job and hours.contains(h)
    val firstRun = if (TRACK_COMPLETE) complete == -1 else served == -1 or served == job
    val publish = not(reused) and (not(GUARD) or (firstRun and (served == -1 or served == job)))
    all {
      job != -1,
      got' = got.union(Set(h)),
      served' = if (publish) job else served,
      hours' = if (not(publish)) hours else if (served == job) hours.union(Set(h)) else Set(h),
      latest' = latest, complete' = complete, job' = job,
    }
  }

  action finish = all {
    job != -1,
    got == HOURS,
    served' = job,
    hours' = HOURS,
    complete' = job,
    job' = -1,
    got' = Set(),
    latest' = latest,
  }

  action giveUp = all {
    job != -1,
    job' = -1,
    got' = Set(),
    latest' = latest, served' = served, hours' = hours, complete' = complete,
  }

  action step = any { newCycle, poll, fetchHour, finish, giveUp }

  // A cycle served only in part is fetched again at the very next check, not when a later cycle happens along.
  val partialIsRetried = (job == -1 and served != -1 and hours != HOURS) implies stale(latest, heldForStale)
  // Once a whole cycle has been held, only a whole one replaces it.
  val wholeStaysWhole = complete != -1 implies hours == HOURS
}

module cycleRefresh {
  import cycleRefreshBase(TRACK_COMPLETE = true, GUARD = true).*
}

module cycleRefreshUntracked {
  import cycleRefreshBase(TRACK_COMPLETE = false, GUARD = true).*
}

module cycleRefreshUnguarded {
  import cycleRefreshBase(TRACK_COMPLETE = true, GUARD = false).*
}
