/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import com.gm2211.turbol.util.BaseTest

import java.time.Instant
import java.time.temporal.ChronoUnit

class RouteAnalyzerTest extends BaseTest {
  import TurbulenceTestData.*

  test(
    "route-analysis/analyze-airport-pair: route analysis classifies a uniformly moderate sky and reports the profile"
  ) {
    val now = Instant.now().truncatedTo(ChronoUnit.HOURS)
    val store = new TurbulenceStore
    store.setForecast(
      Range.inclusive(0, 10)
        .map(h =>
          uniformFrame(FrameKind.Forecast, now.plus(h.toLong, ChronoUnit.HOURS), Map(3000 -> 0.05, 35000 -> 0.2))
        )
        .toVector
    )
    val analysis =
      RouteAnalyzer.analyzeFlight(store, 40.6413, -73.7781, 33.9416, -118.4085, now, None, AircraftResponse.medium)
    analysis.totalDistanceKm shouldBe 3983.0 +- 10
    analysis.cruiseAltitudeFt shouldBe 35000
    analysis.durationMinutes shouldBe 308.0 +- 5 // 3983 km at 830 km/h + 20 min climb/descent penalty
    analysis.summary.worstCategory shouldBe TurbulenceCategory.Moderate
    analysis.points.head.altitudeFt shouldBe 0
    analysis.points.map(_.altitudeFt).max shouldBe 35000
    analysis.summary.coveragePercent shouldBe 100.0
  }

  test("remaining-route analysis starts at the aircraft's altitude") {
    val store = new TurbulenceStore
    val a = RouteAnalyzer.analyzeRemaining(
      store,
      39.0,
      -98.0,
      37000,
      Some(450),
      Some(270),
      None,
      Instant.now(),
      AircraftResponse.forClass(AircraftClass.Heavy)
    )
    a.points.head.altitudeFt shouldBe 37000
    a.points.last.altitudeFt shouldBe 37000
    a.durationMinutes shouldBe 90.0 +- 1
    a.summary.worstCategory shouldBe TurbulenceCategory.NoData
  }

  private val now = Instant.now().truncatedTo(ChronoUnit.HOURS)

  private def forecast(edrByLevel: Map[Int, Double], hours: Int = 8): TurbulenceStore = {
    val store = new TurbulenceStore
    store.setForecast(
      Range.inclusive(0, hours)
        .map(h => uniformFrame(FrameKind.Forecast, now.plus(h.toLong, ChronoUnit.HOURS), edrByLevel))
        .toVector
    )
    store
  }

  /** JFK to LAX leaving at `departure`. */
  private def transcon(store: TurbulenceStore, departure: Instant = now): RouteAnalysis =
    RouteAnalyzer.analyzeFlight(store, 40.64, -73.78, 33.94, -118.41, departure, None, AircraftResponse.medium)

  test("route-analysis/near-ground-excluded: bumps below 2,000 ft show but don't count") {
    // Severe down low, smooth above.
    val a = transcon(forecast(Map(1000 -> 0.6, 2000 -> 0.05, 35000 -> 0.05)))
    val low = a.points.filter(_.nearGround)
    low should not be empty
    low.map(_.altitudeFt).max should be < 2000
    low.head.category shouldBe TurbulenceCategory.Severe
    a.segments.head.category shouldBe TurbulenceCategory.Severe
    a.summary.worstCategory shouldBe TurbulenceCategory.Smooth
    a.summary.maxEdr.get shouldBe 0.05 +- 0.01
    a.summary.verdict shouldBe "Smooth ride: no significant turbulence expected."
    a.summary.percentByCategory("Severe") shouldBe 0.0
    a.summary.minutesByCategory("Severe") shouldBe 0.0
    a.summary.percentByCategory("Smooth") shouldBe 100.0
  }

  test("route-analysis/plain-language-verdict: one sentence for the worst en-route category") {
    val verdicts = Seq(0.05, 0.13, 0.2, 0.5, 0.9).map(edr => transcon(forecast(Map(35000 -> edr))).summary.verdict)
    verdicts(0) shouldBe "Smooth ride: no significant turbulence expected."
    verdicts(1) shouldBe "Mostly smooth, with occasional light bumps. Nothing to worry about."
    verdicts(2) should fullyMatch regex
      "Some bumps likely, worst around \\d+(h\\d\\d)?m?( min)? into the flight\\. Keep your seatbelt fastened\\."
    verdicts(3) should startWith("Buckle up: severe turbulence is forecast around ")
    verdicts(4) should startWith("Expect a rough ride: extreme turbulence")
  }

  test("route-analysis/plain-language-verdict: past the global forecast's reach it says how far it reaches") {
    val store = new TurbulenceStore
    store.setGlobal(Vector(uniformFrame(FrameKind.Global, now, Map(35000 -> 0.05))))
    val wholly = transcon(store, now.plus(48, ChronoUnit.HOURS)).summary.verdict
    wholly should startWith("No forecast yet: forecasts reach ")
    wholly should include(RouteAnalyzer.utc(now.plus(3, ChronoUnit.HOURS)))
    wholly should include("Check back after about ")
    // Only partly past it: the verdict speaks for what's covered, with a note for the rest.
    val partly = transcon(store, now).summary
    partly.verdict shouldBe "Smooth ride: no significant turbulence expected."
    partly.notes.filter(_.startsWith("The forecast only reaches")).mkString should include("fills in after about")
    transcon(new TurbulenceStore).summary.verdict shouldBe "No turbulence data for this route yet."
  }

  test("route-analysis/timeline-and-breakdown: category segments, minutes and share of each, and the worst point") {
    // Moderate at cruise, smooth lower down.
    val a = transcon(forecast(Map(10000 -> 0.05, 35000 -> 0.2)))
    a.segments.map(_.category) should contain allOf (TurbulenceCategory.Smooth, TurbulenceCategory.Moderate)
    a.segments.head.startMinute shouldBe 0.0
    a.segments.last.endMinute shouldBe a.durationMinutes
    a.segments.zip(a.segments.drop(1)).foreach { (x, y) =>
      x.endMinute shouldBe y.startMinute
      x.category should not be y.category
    }
    val s = a.summary
    s.percentByCategory.values.sum shouldBe 100.0 +- 0.5
    val enRoute = a.points.filterNot(_.nearGround)
    s.minutesByCategory("Moderate") shouldBe
      enRoute.count(_.category == TurbulenceCategory.Moderate) * a.durationMinutes / (a.points.size - 1) +- 0.1
    val worst = enRoute.maxBy(_.edr.get)
    (s.worstMinute, s.worstLat, s.worstLon) shouldBe
      ((Some(worst.minutesFromStart), Some(worst.lat), Some(worst.lon)))
    a.points.map(_.category).distinct.size should be > 1
  }

  test("route-analysis/coverage-notes: says how much comes from the global layer, and names its cycle") {
    val store = new TurbulenceStore
    store.setGlobal(Range.inclusive(0, 3).map(k =>
      uniformFrame(FrameKind.Global, now.plus(3L * k, ChronoUnit.HOURS), Map(35000 -> 0.05))
    ).toVector)
    // London to Rome: all outside GTG.
    val a = RouteAnalyzer.analyzeFlight(store, 51.47, -0.45, 41.8, 12.24, now, None, AircraftResponse.medium)
    a.summary.notes.head should startWith("100% of the route is outside GTG coverage")
    a.summary.notes.head should include("global forecast")
    a.dataSources.globalIssued shouldBe Some(now)
  }

  test("route-analysis/coverage-notes: says why data is missing") {
    def notes(store: TurbulenceStore, departure: Instant = now) =
      RouteAnalyzer.analyzeFlight(
        store,
        51.47,
        -0.45,
        41.8,
        12.24,
        departure,
        None,
        AircraftResponse.medium
      ).summary.notes
    notes(new TurbulenceStore).mkString(" ") should
      include("outside GTG coverage (contiguous US and nearby) and the global forecast has no data for it yet")
    notes(new TurbulenceStore(loading = Set("forecast", "global"))).mkString(" ") should
      include("The GTG forecast and global forecast is still loading after a server update")
    notes(new TurbulenceStore).mkString(" ") should include("Turbulence data is still loading.")
    // A transcontinental flight that runs past the forecast's last hour.
    transcon(forecast(Map(35000 -> 0.05), hours = 1)).summary.notes.mkString(" ") should
      include("The forecast only reaches ")
    notes(new TurbulenceStore, now.plus(30, ChronoUnit.HOURS)).mkString(" ") should
      include("beyond the 18-hour GTG forecast horizon")
  }
}
