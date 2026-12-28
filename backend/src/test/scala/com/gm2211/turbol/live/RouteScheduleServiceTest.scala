/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.live

import com.gm2211.turbol.util.{BaseTest, MoreExecutors, Reflect}
import com.google.common.cache.Cache

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}
import java.time.{Instant, LocalDate, ZoneOffset}
import java.util.zip.GZIPOutputStream
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.concurrent.duration.DurationInt
import scala.util.Using

class RouteScheduleServiceTest extends BaseTest {
  private val today = LocalDate.now(ZoneOffset.UTC)

  private def directory(rows: String*): RouteDirectory = {
    val dir: Path = Files.createTempDirectory("routes")
    dir.toFile.deleteOnExit()
    val file = dir.resolve("routes.csv.gz")
    file.toFile.deleteOnExit()
    Using.resource(new GZIPOutputStream(Files.newOutputStream(file)))(
      _.write(rows.mkString("\n").getBytes(StandardCharsets.UTF_8))
    )
    RouteDirectory(dir)
  }

  private def place(code: String) = Place(code, code, 40, -70, Some(s"K$code"))

  /** The timetable page's answer for a route and day, as if it had just been read. */
  private def published(from: String, to: String, flights: TimetableFlight*): Unit =
    Reflect
      .field[Cache[String, Seq[TimetableFlight]]](Timetable, "cache")
      .put(s"$from-$to-$today", flights)

  private def flight(number: String, hour: Int, shares: String*) = {
    val departure = today.atTime(hour, 40).toInstant(ZoneOffset.UTC)
    TimetableFlight(
      number,
      number.substring(0, 2),
      number.substring(2),
      s"${number.substring(0, 2)} Air",
      departure,
      departure.plusSeconds(8 * 3600),
      f"$hour%02d:40",
      "06:45",
      1,
      shares
    )
  }

  private def noon(day: LocalDate): Instant = day.atTime(0, 0).toInstant(ZoneOffset.UTC)

  test("route-analysis/route-flights-for-day: lists every timetabled flight of the day, by departure") {
    published("QAA", "QBB", flight("AA198", 18), flight("DL286", 16, "AF8833"))
    val service = RouteScheduleService(new LiveTrafficService, directory())
    val s = service.schedule(place("QAA"), place("QBB"), noon(today), noon(today.plusDays(1)), Some(today))
    s.source shouldBe "timetable"
    s.timetableDay shouldBe None
    s.flights.map(_.flightNumber) shouldBe List(Some("DL286"), Some("AA198"))
    val dl = s.flights.head
    dl.airline shouldBe Some("DL Air")
    (dl.departureLocal, dl.arrivalLocal, dl.arrivalDayOffset) shouldBe ((Some("16:40"), Some("06:45"), 1))
    dl.codeshares shouldBe List("AF8833")
    // The analysis starts shortly after the gate time; the type isn't known until it has been seen.
    dl.takeoff shouldBe dl.departure.plus(RouteScheduleService.taxiOut)
    dl.typeCode shouldBe None
  }

  test("route-analysis/route-flights-for-day: beyond the pages' reach the week before stands in, and it says so") {
    published("QCC", "QDD", flight("DL286", 16))
    val service = RouteScheduleService(new LiveTrafficService, directory())
    val later = today.plusWeeks(1)
    val s = service.schedule(place("QCC"), place("QDD"), noon(later), noon(later.plusDays(1)), Some(later))
    s.timetableDay shouldBe Some(today)
    s.flights.map(f => LocalDate.ofInstant(f.departure, ZoneOffset.UTC)) shouldBe List(later)
  }

  test("route-analysis/route-flights-for-day: without a timetable, flights seen flying the route, and it says so") {
    val day = today.minusDays(30)
    val observed = today.minusDays(1).atTime(21, 0).toInstant(ZoneOffset.UTC)
    val leg = FlownLeg(
      "DAL286",
      "abc123",
      Some("B763"),
      None,
      Vector(TrackPoint(observed, 40, -70, 0), TrackPoint(observed.plusSeconds(8 * 3600), 45, 9, 0))
    )
    val traffic = new LiveTrafficService
    Reflect.field[Cache[String, Option[FlightRoute]]](traffic, "routeCache").put("DAL286", None)
    val service = RouteScheduleService(traffic, directory("DAL286,DAL,286,DAL,KQEE-KQFF"))
    Reflect.field[Cache[String, Seq[FlownLeg]]](service, "flown").put("KQEE-KQFF", Seq(leg))
    val s = service.schedule(place("QEE"), place("QFF"), noon(day), noon(day.plusDays(1)), Some(day))
    s.source shouldBe "adsb"
    s.note.get should include("timetable couldn't be read")
    s.flights.map(f => (f.callsign, f.takeoff, f.typeCode)) shouldBe
      List(("DAL286", day.atTime(21, 0).toInstant(ZoneOffset.UTC), Some("B763")))
  }

  test("route-analysis/track-search-low-priority: track searches run on the lowest-priority threads") {
    val service = RouteScheduleService(new LiveTrafficService, directory())
    // The pool each flight's search runs on, and the one the two-day history scan runs on.
    val historyMethod = service.getClass.getDeclaredMethod("given_ExecutionContext")
    historyMethod.setAccessible(true)
    val history = historyMethod.invoke(service).asInstanceOf[ExecutionContext]
    def on(pool: ExecutionContext): (String, Option[Int]) =
      Await.result(
        Future {
          val nice =
            Option.when(Files.exists(Paths.get("/proc/thread-self")))(MoreExecutors.niceOfCurrentThread)
          Thread.currentThread.getName -> nice
        }(using pool),
        10.seconds
      )
    val search = on(Reflect.field[ExecutionContext](service, "searchPool"))
    search._1 should startWith("track-search-")
    val scan = on(history)
    scan._1 should startWith("history-")
    // Linux (production) is where the priority takes effect.
    Seq(search, scan).flatMap(_._2).foreach(_ shouldBe 19)
  }
}
