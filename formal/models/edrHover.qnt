// Hovering the map shows the EDR reading for the cell under the pointer (live-map/edr-on-hover).
//
// Mapping to production code (frontend/src/components/turbulence/EdrHover.vue):
//   current    currentKey                    tip       tip.value (none, loading, or a cell's reading)
//   timer      the pending window.setTimeout  lookups   lookup(cell) calls awaiting fetchCell
//   resolved   the resolved cache             move      update() from mousemove or a tap
//   fire       the timer runs lookup(cell)    reply     a fetchCell promise settles for one lookup
//   hide       hide() on movestart or mouseout
// A reply renders only when its cell is still currentKey and a tip is showing.

module edrHoverCore {
  // lookup() drops a reply whose cell is no longer currentKey.
  const DROP_STALE: bool

  pure val cells = Set(1, 2, 3)
  pure val none = 0
  // tip.value: hidden, the loading placeholder, or the reading of one cell.
  pure val hidden = -1
  pure val loading = -2

  var current: int
  var tip: int
  var timer: int
  var lookups: Set[int]
  var resolved: Set[int]

  action init = all {
    current' = none, tip' = hidden, timer' = none, lookups' = Set(), resolved' = Set(),
  }

  // update(latlng) with the pointer over cell `c`.
  action move = {
    nondet c = cells.oneOf()
    all {
      lookups' = lookups,
      resolved' = resolved,
      if (resolved.contains(c)) all {
        current' = c, tip' = c, timer' = none,
      } else if (c != current or tip == loading or tip == hidden) all {
        current' = c, tip' = loading, timer' = c,
      } else all {
        current' = current, tip' = tip, timer' = none,
      },
    }
  }

  // The timer runs lookup(cell), which awaits the shared fetch for that cell.
  action fire = all {
    timer != none,
    lookups' = lookups.union(Set(timer)),
    timer' = none,
    current' = current, tip' = tip, resolved' = resolved,
  }

  // A fetch settles; the lookups waiting on it continue in any order relative to other cells.
  action reply = {
    nondet c = lookups.oneOf()
    all {
      lookups.contains(c),
      lookups' = lookups.exclude(Set(c)),
      resolved' = resolved.union(Set(c)),
      current' = current,
      timer' = timer,
      tip' = if (tip != hidden and (c == current or not(DROP_STALE))) c else tip,
    }
  }

  action hide = all {
    current' = none, tip' = hidden, timer' = none,
    lookups' = lookups, resolved' = resolved,
  }

  action step = any { move, fire, reply, hide }

  // The tip never shows a reading from a cell other than the one under the pointer.
  val neverShowsOtherCell = (tip != hidden and tip != loading) implies tip == current

}

module edrHover {
  import edrHoverCore(DROP_STALE = true).*
}

module edrHoverLateReplyWins {
  import edrHoverCore(DROP_STALE = false).*
}
