/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.live

import com.gm2211.turbol.turbulence.*
import com.gm2211.turbol.util.{BaseTest, Reflect}
import com.google.common.cache.Cache

import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.concurrent.ConcurrentHashMap
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, Future, Promise}

class LiveFlightTrackerTest extends BaseTest {
  import TurbulenceTestData.*

  private val jfk = Place("JFK", "JFK", 40.64, -73.78, Some("KJFK"))
  private val lax = Place("LAX", "LAX", 33.94, -118.41, Some("KLAX"))
  private val now = Instant.now().truncatedTo(ChronoUnit.SECONDS)

  private def plane(hex: String, lon: Double = -95.0, track: Double = 265, callsign: Option[String] = None) =
    LiveAircraft(
      hex,
      callsign,
      None,
      Some("A320"),
      Some("A3"),
      38.5,
      lon,
      Some(35000),
      onGround = false,
      Some(450),
      Some(track),
      Some(0),
      0
    )

  /** A tracker whose map traffic saw `seen` that many seconds before `now`, and whose adsb.lol answers as `adsbLol`. */
  private class Setup(
    hex: String,
    adsbLol: Future[Option[LiveAircraft]],
    seen: Option[(LiveAircraft, Long)] = None,
    store: TurbulenceStore = new TurbulenceStore
  ) {
    val traffic = new LiveTrafficService
    val tracker = LiveFlightTracker(store, traffic)
    seen.foreach { case (aircraft, secondsAgo) =>
      Reflect
        .field[ConcurrentHashMap[LiveTrafficService.Cell, (Instant, Seq[LiveAircraft])]](traffic, "cells")
        .put(LiveTrafficService.Cell(0, 0), (now.minusSeconds(secondsAgo), Seq(aircraft)))
    }
    Reflect.field[ConcurrentHashMap[String, Future[Option[LiveAircraft]]]](tracker, "fetching").put(hex, adsbLol)

    def route(callsign: String, r: FlightRoute): Unit =
      Reflect.field[Cache[String, Option[FlightRoute]]](traffic, "routeCache").put(callsign, Some(r))
  }

  private def never = Promise[Option[LiveAircraft]]().future

  private def timed[T](body: => T): (T, Long) = {
    val start = System.nanoTime()
    val result = body
    (result, (System.nanoTime() - start) / 1000000)
  }

  test(
    "follow-flight/follow-first-update-from-cache: a sighting of the last 5 minutes starts at once, dead-reckoned"
  ) {
    val s = new Setup("aaa001", never, Some(plane("aaa001") -> 120))
    val (u, ms) = timed(s.tracker.update("AAA001", now, fresh = false))
    ms should be < 1000L
    val a = u.aircraft.get
    a.seenSecondsAgo shouldBe 120.0 +- 1
    // 450 kt westward for two minutes: about 28 km.
    RouteAnalyzer.greatCircleKm(38.5, -95.0, a.lat, a.lon) shouldBe 450 * 1.852 * 120 / 3600 +- 0.5
    a.lon should be < -95.0
    u.status shouldBe "tracking"
  }

  test(
    "follow-flight/follow-first-update-from-cache: without one it gives adsb.lol 3 s, then takes an older sighting"
  ) {
    val s = new Setup("aaa002", never, Some(plane("aaa002") -> 600))
    val (u, ms) = timed(s.tracker.update("aaa002", now, fresh = false))
    ms should (be >= 2900L and be < 4500L)
    u.aircraft.get.seenSecondsAgo shouldBe 600.0 +- 1
  }

  test("follow-flight/follow-first-update-from-cache: adsb.lol's answer is used when the map never saw the aircraft") {
    val s = new Setup("aaa003", Future.successful(Some(plane("aaa003"))))
    s.tracker.update("aaa003", now, fresh = false).aircraft.get.hex shouldBe "aaa003"
  }

  test("follow-flight/follow-first-update-from-cache: later updates ask adsb.lol, and fall back to the cache") {
    val answered = new Setup("aaa004", Future.successful(Some(plane("aaa004", lon = -97))), Some(plane("aaa004") -> 60))
    answered.tracker.update("aaa004", now).aircraft.get.lon shouldBe -97.0
    val failed = new Setup("aaa005", Future.successful(None), Some(plane("aaa005") -> 60))
    failed.tracker.update("aaa005", now).aircraft.get.seenSecondsAgo shouldBe 60.0 +- 1
    val gone = new Setup("aaa006", Future.successful(None))
    gone.tracker.update("aaa006", now).status shouldBe "lost"
  }

  test("follow-flight/follow-updates-delivered-promptly: adsb.lol gets at most 2 s, then the latest report stands in") {
    val s = new Setup("aaa007", never, Some(plane("aaa007") -> 100))
    val (u, ms) = timed(s.tracker.update("aaa007", now))
    ms should (be >= 1900L and be < 3500L)
    u.aircraft.get.seenSecondsAgo shouldBe 100.0 +- 1
    u.aircraft.get.lon should be < -95.0
  }

  test("follow-flight/follow-updates-delivered-promptly: with a report of the last 25 s, adsb.lol gets only 0.3 s") {
    val s = new Setup("aaa008", never, Some(plane("aaa008") -> 10))
    val (u, ms) = timed(s.tracker.update("aaa008", now))
    ms should (be >= 280L and be < 1500L)
    u.aircraft.get.seenSecondsAgo shouldBe 10.0 +- 1
  }

  test("follow-flight/route-only-if-heading-there: the scheduled route is flown only when headed for its end") {
    def follow(hex: String, track: Double) = {
      val s = new Setup(hex, never, Some(plane(hex, track = track, callsign = Some("TST1")) -> 0))
      s.route("TST1", FlightRoute("TST1", None, None, jfk, lax))
      s.tracker.update(hex, now, fresh = false)
    }
    val there = follow("aaa009", 260)
    there.usingRoute shouldBe true
    val end = there.ahead.get.points.last
    RouteAnalyzer.greatCircleKm(end.lat, end.lon, lax.lat, lax.lon) should be < 1.0
    end.altitudeFt should be < 2000

    val away = follow("aaa010", 80)
    away.usingRoute shouldBe false
    // Straight ahead along its track for the look-ahead, still at altitude.
    val straight = away.ahead.get.points.last
    straight.lon should be > -95.0
    straight.altitudeFt shouldBe 35000
    away.route.map(_.callsign) shouldBe Some("TST1")
  }

  // What's coming: the points of a 90-minute look-ahead, one a minute, each in the category asked for.
  private def ahead(category: Int => TurbulenceCategory): RouteAnalysis = {
    val a = RouteAnalyzer
      .analyzeRemaining(new TurbulenceStore, 39, -98, 35000, Some(450), Some(270), None, now, AircraftResponse.medium)
    val points =
      Range.inclusive(0, 90).map(m => a.points.head.copy(minutesFromStart = m.toDouble, category = category(m)))
    a.copy(points = points)
  }

  private def headline(category: Int => TurbulenceCategory, edrNow: Option[Double]): String =
    LiveFlightTracker.upcoming(ahead(category), edrNow, AircraftResponse.medium).headline

  test("follow-flight/next-hour-headline: says what it's like now and when the next bumps come, for how long") {
    import TurbulenceCategory.*
    val smoothNow = Some(0.05)
    headline(m => if (m >= 12 && m < 17) Light else Smooth, smoothNow) shouldBe
      "Smooth now. Light bumps expected in about 12 min for about 5 min."
    headline(m => if (m >= 40) Moderate else Smooth, smoothNow) shouldBe
      "Smooth now. Moderate bumps expected in about 40 min."
    headline(_ => Moderate, Some(0.3)) shouldBe "Moderate turbulence right now."
    // Bumps more than an hour out aren't the next hour's.
    headline(m => if (m >= 70) Severe else Smooth, smoothNow) shouldBe "Smooth now, and smooth for the next hour."
    val u = LiveFlightTracker.upcoming(
      ahead(m => if (m >= 20 && m < 30) Moderate else Smooth),
      smoothNow,
      AircraftResponse.medium
    )
    u.worstNextHour shouldBe Moderate
    u.nextBumpInMinutes shouldBe Some(20.0)
    u.nextBumpForMinutes shouldBe Some(10.0)
  }

  test("follow-flight/no-data-outside-coverage: with no data anywhere the headline says so, not smooth") {
    val s = new Setup("aaa011", never, Some(plane("aaa011") -> 0))
    val u = s.tracker.update("aaa011", now, fresh = false)
    u.edrNow shouldBe None
    u.upcoming.get.headline shouldBe "No turbulence data here right now."
  }

  test("follow-flight/no-data-outside-coverage: gaps are never called smooth") {
    import TurbulenceCategory.*
    // No data where the aircraft is now, data further on.
    headline(m => if (m < 30) NoData else Smooth, None) shouldBe "No turbulence data here right now."
    headline(m => if (m < 30) NoData else Light, None) shouldBe
      "No turbulence data here right now. Light bumps expected in about 30 min."
    // Smooth now, but the data runs out within the hour.
    headline(m => if (m < 30) Smooth else NoData, Some(0.05)) shouldBe
      "Smooth now. No turbulence data for part of the next hour."
  }

  test("follow-flight/no-data-outside-coverage: the store answers no data where neither layer has any") {
    val store = new TurbulenceStore
    store.setForecast(Vector(uniformFrame(FrameKind.Forecast, now, Map(35000 -> 0.05))))
    // Over the North Atlantic, outside GTG's grid, with no global layer.
    store.sample(50, -30, 35000, now).source shouldBe EdrSource.NoData
    val s = new Setup("aaa012", never, Some(plane("aaa012", lon = -30).copy(lat = 50) -> 0), store)
    s.tracker.update("aaa012", now, fresh = false).upcoming.get.headline shouldBe "No turbulence data here right now."
  }

  test("follow-flight/follow-first-update-from-cache: each later update asks adsb.lol anew, one ask at a time") {
    val running = new ConcurrentHashMap[String, Future[Int]]()
    // A run that is done before anything can be chained to it (a fast failure) still leaves, so the next one starts.
    Await.result(LiveFlightTracker.shared(running, "a")(Future.successful(1)), 1.second) shouldBe 1
    running.size shouldBe 0
    Await.result(LiveFlightTracker.shared(running, "a")(Future.successful(2)), 1.second) shouldBe 2
    // While one is under way it's shared, and gone when it completes.
    val slow = Promise[Int]()
    val first = LiveFlightTracker.shared(running, "a")(slow.future)
    LiveFlightTracker.shared(running, "a")(fail("a second ask while one is under way")) shouldBe first
    slow.success(3)
    running.size shouldBe 0
  }
}
