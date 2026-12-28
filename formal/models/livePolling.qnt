// The live map's polling chains against the page being hidden or idle (live-map/pause-when-hidden-or-idle).
//
// Mapping to production code (frontend/src):
//   visible, idle, active()     util/usePageActive.ts createPageActivity (active = visible && !idle)
//   onActiveChange              views/LiveMapView.vue watch(pageActive) and FollowStrip.vue watch(pageActive, connect)
//   mount                       LiveMapView.vue onMounted: refreshStatus(), startTracked(); FollowStrip connect()
//   statusTimer / statusReply   refreshStatus: re-arms statusTimer in `finally` only while active
//   trafficStart / trafficReply refreshTraffic: returns early while inactive, re-arms only while active
//   panDebounce                 the map's moveend handler: arms trafficTimer whether or not the page is active
//   trackedArmed                the 15 s setInterval of startTracked/refreshTracked
//   streamOpen                  the followed flight's EventSource (api/follow.ts followFlight)
// The traffic mode is "All" and a flight is added and followed, so every chain exists.
// Vue runs the watcher right after the flag changes, so a change and its watcher are one step.

module livePollingCore {
  // startTracked does nothing while the page is inactive (false: the page opened in a background tab polls anyway).
  const GUARD_TRACKED: bool
  // The watcher restarts the tracked-flight interval when the page becomes active again.
  const RESUME_TRACKED: bool

  var mounted: bool
  var visible: bool
  var idle: bool
  var statusArmed: bool
  var statusInFlight: bool
  var trafficArmed: bool
  var trafficInFlight: bool
  var trackedArmed: bool
  var streamOpen: bool
  // Set when a timer, interval or open stream asked the server for something while nobody was looking.
  var polledInactive: bool

  val active = visible and not(idle)

  action init = all {
    mounted' = false, visible' = true, idle' = false,
    statusArmed' = false, statusInFlight' = false,
    trafficArmed' = false, trafficInFlight' = false,
    trackedArmed' = false, streamOpen' = false, polledInactive' = false,
  }

  // The page opens, in the foreground or in a background tab.
  action mount = all {
    not(mounted),
    mounted' = true,
    nondet shown = Set(true, false).oneOf()
    all {
      visible' = shown,
      idle' = false,
      statusInFlight' = true,
      trafficInFlight' = shown,
      trackedArmed' = if (GUARD_TRACKED) shown else true,
      streamOpen' = shown,
    },
    statusArmed' = false, trafficArmed' = false, polledInactive' = polledInactive,
  }

  // visibilitychange, the idle timer and input all end here: the flags change and the watchers run.
  action setActivity(v: bool, i: bool): bool = {
    val now = v and not(i)
    all {
      mounted,
      v != visible or i != idle,
      visible' = v,
      idle' = i,
      if (now == active) all {
        statusArmed' = statusArmed, statusInFlight' = statusInFlight,
        trafficArmed' = trafficArmed, trafficInFlight' = trafficInFlight,
        trackedArmed' = trackedArmed, streamOpen' = streamOpen,
      } else if (now) all {
        statusArmed' = statusArmed, statusInFlight' = true,
        trafficArmed' = false, trafficInFlight' = true,
        trackedArmed' = if (RESUME_TRACKED) true else trackedArmed, streamOpen' = true,
      } else all {
        statusArmed' = false, statusInFlight' = statusInFlight,
        trafficArmed' = false, trafficInFlight' = trafficInFlight,
        trackedArmed' = false, streamOpen' = false,
      },
      mounted' = mounted,
      polledInactive' = polledInactive,
    }
  }

  action statusReply = all {
    statusInFlight,
    statusInFlight' = false,
    statusArmed' = active,
    mounted' = mounted, visible' = visible, idle' = idle, trafficArmed' = trafficArmed,
    trafficInFlight' = trafficInFlight, trackedArmed' = trackedArmed, streamOpen' = streamOpen,
    polledInactive' = polledInactive,
  }

  action statusTimer = all {
    statusArmed,
    statusArmed' = false,
    statusInFlight' = true,
    polledInactive' = (polledInactive or not(active)),
    mounted' = mounted, visible' = visible, idle' = idle, trafficArmed' = trafficArmed,
    trafficInFlight' = trafficInFlight, trackedArmed' = trackedArmed, streamOpen' = streamOpen,
  }

  action trafficReply = all {
    trafficInFlight,
    trafficInFlight' = false,
    trafficArmed' = active,
    mounted' = mounted, visible' = visible, idle' = idle, statusArmed' = statusArmed,
    statusInFlight' = statusInFlight, trackedArmed' = trackedArmed, streamOpen' = streamOpen,
    polledInactive' = polledInactive,
  }

  // The timer may belong to a reply or to a pan: refreshTraffic checks the flag again before asking.
  action trafficTimer = all {
    trafficArmed,
    trafficArmed' = false,
    trafficInFlight' = (trafficInFlight or active),
    mounted' = mounted, visible' = visible, idle' = idle, statusArmed' = statusArmed,
    statusInFlight' = statusInFlight, trackedArmed' = trackedArmed, streamOpen' = streamOpen,
    polledInactive' = polledInactive,
  }

  action panDebounce = all {
    mounted,
    trafficArmed' = true,
    mounted' = mounted, visible' = visible, idle' = idle, statusArmed' = statusArmed,
    statusInFlight' = statusInFlight, trafficInFlight' = trafficInFlight,
    trackedArmed' = trackedArmed, streamOpen' = streamOpen, polledInactive' = polledInactive,
  }

  // The interval and the stream ask the server without looking at the flag.
  action trackedOrStream = all {
    trackedArmed or streamOpen,
    polledInactive' = (polledInactive or not(active)),
    mounted' = mounted, visible' = visible, idle' = idle, statusArmed' = statusArmed,
    statusInFlight' = statusInFlight, trafficArmed' = trafficArmed, trafficInFlight' = trafficInFlight,
    trackedArmed' = trackedArmed, streamOpen' = streamOpen,
  }

  action step = any {
    mount,
    nondet v = Set(true, false).oneOf()
    nondet i = Set(true, false).oneOf()
    setActivity(v, i),
    statusReply,
    statusTimer,
    trafficReply,
    trafficTimer,
    panDebounce,
    trackedOrStream,
  }

  val noPollWhileInactive = not(polledInactive)

  // While someone is looking, no chain has stopped for good.
  val chainsAliveWhileActive = (mounted and active) implies and {
    statusArmed or statusInFlight,
    trafficArmed or trafficInFlight,
    trackedArmed,
    streamOpen,
  }
}

module livePolling {
  import livePollingCore(GUARD_TRACKED = true, RESUME_TRACKED = true).*
}

// The code as it was: onMounted started the tracked-flight interval even in a background tab.
module livePollingUnguarded {
  import livePollingCore(GUARD_TRACKED = false, RESUME_TRACKED = true).*
}

module livePollingNoResume {
  import livePollingCore(GUARD_TRACKED = true, RESUME_TRACKED = false).*
}
