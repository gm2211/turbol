// The path ahead of a followed flight, across the server's stream and the page.
//
// version        the analysis of the path ahead the server would compute now (-1: none, the aircraft is lost or on
//                the ground). Stands for AheadPointsGate's signature (size, categories, rounded last point):
//                backend endpoints/LiveEndpoint.scala.
// gateLast, sinceSent  AheadPointsGate.apply's `last` and `sinceSent`; `refreshEvery` is its constructor argument.
// kept           keepAheadPoints' `last`: frontend src/api/follow.ts.
// update         one tick of GET /live/flights/{hex}/stream delivered to followFlight's onmessage.
// reconnect      the stream closes and reopens (tab hidden, idle, or EventSource retrying after a drop): the server
//                makes a new gate per request (Stream.eval(IO(new AheadPointsGate))), the page a new keepAheadPoints.
//                In followStreamBroken one gate outlives the stream.
module followStreamBase {
  const gatePerStream: bool
  // The gate's refresh of an unchanged path (false in followStreamNoRefresh).
  const resends: bool
  pure val refreshEvery = 2
  var version: int
  var gateLast: int
  var sinceSent: int
  var kept: int
  // What the last delivered update had on the map, and the analysis it was an update about.
  var shown: int
  var about: int

  action init = all {
    version' = 0,
    gateLast' = -1,
    sinceSent' = 0,
    kept' = -1,
    shown' = -1,
    about' = -1,
  }

  action analysisChanges = {
    nondet v = Set(-1, 0, 1, 2).oneOf()
    all {
      version' = v,
      gateLast' = gateLast,
      sinceSent' = sinceSent,
      kept' = kept,
      shown' = shown,
      about' = about,
    }
  }

  action update = {
    val send = version != -1 and (gateLast != version or (resends and sinceSent >= refreshEvery))
    val points = if (send) version else kept
    all {
      version' = version,
      gateLast' = version,
      sinceSent' = if (version == -1 or send) 0 else sinceSent + 1,
      // An update with no analysis leaves the page's last points alone; it draws no path.
      kept' = if (send) version else kept,
      shown' = if (version == -1) -1 else points,
      about' = version,
    }
  }

  action reconnect = all {
    version' = version,
    gateLast' = if (gatePerStream) -1 else gateLast,
    sinceSent' = if (gatePerStream) 0 else sinceSent,
    kept' = -1,
    shown' = -1,
    about' = -1,
  }

  action step = any { analysisChanges, update, reconnect }

  // Every delivered update leaves the map with the path of the analysis it is about, though most carry none.
  val pathMatchesAnalysis = shown == about
  // The unchanged path is still sent again every so often.
  val resentRegularly = sinceSent <= refreshEvery
}

module followStream {
  import followStreamBase(gatePerStream = true, resends = true).*
}

module followStreamBroken {
  import followStreamBase(gatePerStream = false, resends = true).*
}

module followStreamNoRefresh {
  import followStreamBase(gatePerStream = true, resends = false).*
}
