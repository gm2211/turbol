/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.endpoints

import cats.effect.IO
import com.gm2211.turbol.live.*
import com.gm2211.turbol.objects.api.location.GPSLocation
import com.gm2211.turbol.objects.internal.model.airports.{Airport, IATACode, ICAOCode}
import com.gm2211.turbol.services.AirportsService
import com.gm2211.turbol.turbulence.*
import com.gm2211.turbol.util.{BaseTest, Reflect}
import com.google.common.cache.Cache
import io.circe.{ACursor, Json}
import io.circe.syntax.*
import org.http4s.circe.*
import org.http4s.{Method, Request, Status, Uri}

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.time.temporal.ChronoUnit
import java.time.{Instant, LocalDate, ZoneOffset}
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPOutputStream
import scala.concurrent.{Future, Promise}
import scala.util.{Success, Try, Using}

class FlightsEndpointTest extends BaseTest {
  import TurbulenceTestData.*

  private val today = LocalDate.now(ZoneOffset.UTC)
  private val now = Instant.now().truncatedTo(ChronoUnit.HOURS)
  // Far enough back that no timetable is read for it, so nothing here needs the network.
  private val pastDay = today.minusDays(30)

  private val jfk = Place("JFK", "JFK", 40.64, -73.78, Some("KJFK"))
  private val lax = Place("LAX", "LAX", 33.94, -118.41, Some("KLAX"))

  private val airports = new AirportsService {
    override def search(query: String, limit: Int): Try[Seq[Airport]] =
      Success(Seq(Airport(s"$query airport", "c", "c", IATACode(query), ICAOCode(s"K$query"), GPSLocation(1, 2))))
  }

  private class Setup(store: TurbulenceStore = new TurbulenceStore) {
    private val dir = Files.createTempDirectory("routes")
    dir.toFile.deleteOnExit()
    Using.resource(new GZIPOutputStream(Files.newOutputStream(dir.resolve("routes.csv.gz"))))(
      _.write("DAL286,DAL,286,DAL,KJFK-KLAX".getBytes(StandardCharsets.UTF_8))
    )
    dir.resolve("routes.csv.gz").toFile.deleteOnExit()
    val traffic = new LiveTrafficService
    val schedules = RouteScheduleService(traffic, RouteDirectory(dir))
    val endpoint = FlightsEndpoint(store, traffic, schedules, airports)
    private val app = endpoint.routes.orNotFound

    def get(path: String): (Status, Json) = run(Request[IO](Method.GET, Uri.unsafeFromString(path)))
    def post(path: String, body: Json): (Status, Json) =
      run(Request[IO](Method.POST, Uri.unsafeFromString(path)).withEntity(body))
    private def run(request: Request[IO]): (Status, Json) = {
      val response = app.run(request).unsafeRunSync()
      response.status -> (if (response.status == Status.Ok) response.as[Json].unsafeRunSync() else Json.Null)
    }

    def analyze(fields: (String, Json)*): ACursor = {
      val (status, json) = post(
        "/analyze",
        Json.obj((Seq("origin" -> place(jfk), "destination" -> place(lax)) ++ fields)*)
      )
      status shouldBe Status.Ok
      json.hcursor
    }

    /** As if a lookup had just seen `callsign` broadcasting `typeCode`. */
    def sighted(callsign: String, typeCode: String, category: String): Unit =
      Reflect
        .field[ConcurrentHashMap[String, (Instant, Option[LiveAircraft])]](endpoint, "sightings")
        .put(
          callsign,
          Instant.now() -> Some(
            LiveAircraft(
              "abc123",
              Some(callsign),
              None,
              Some(typeCode),
              Some(category),
              39,
              -90,
              Some(35000),
              onGround = false,
              Some(450),
              Some(270),
              None,
              0
            )
          )
        ): Unit

    def legs(flown: FlownLeg*): Unit =
      Reflect.field[Cache[String, Seq[FlownLeg]]](schedules, "flown").put("KJFK-KLAX", flown)

    def cacheSize(name: String): Long = Reflect.field[Cache[?, ?]](endpoint, name).size()
  }

  private def place(p: Place): Json =
    Json.obj(
      "code" -> p.code.asJson,
      "name" -> p.name.asJson,
      "lat" -> p.lat.asJson,
      "lon" -> p.lon.asJson,
      "icao" -> p.icao.asJson
    )

  private val onPastDay = "day" -> pastDay.toString.asJson

  private def options(a: ACursor): Map[String, ACursor] =
    a.downField("pathOptions").values.get.map(o => o.hcursor.get[String]("kind").toOption.get -> o.hcursor).toMap

  private def notes(a: ACursor): Seq[String] = a.downField("summary").get[Seq[String]]("notes").toOption.get

  /** A JFK–LAX leg that bulges `northDeg` north of the straight line, taking off `daysAgo` days ago. */
  private def leg(hex: String, northDeg: Double, daysAgo: Int): FlownLeg = {
    val takeoff = now.minus(daysAgo.toLong, ChronoUnit.DAYS)
    val points = Range.inclusive(0, 10).map { k =>
      val f = k / 10.0
      val (lat, lon) = RouteAnalyzer.intermediate(jfk.lat, jfk.lon, lax.lat, lax.lon, f)
      val altitude = if (k == 0 || k == 10) 0.0 else 33000.0
      TrackPoint(takeoff.plusSeconds(k * 1800L), lat + northDeg * math.sin(math.Pi * f), lon, altitude)
    }.toVector
    FlownLeg("DAL286", hex, Some("B763"), None, points)
  }

  test("route-analysis/analyze-airport-pair: a great circle, climbing, cruising and descending, against the forecast") {
    val store = new TurbulenceStore
    store.setForecast(
      Range.inclusive(0, 8).map(h =>
        uniformFrame(FrameKind.Forecast, now.plus(h.toLong, ChronoUnit.HOURS), Map(3000 -> 0.05, 35000 -> 0.2))
      ).toVector
    )
    val before = Instant.now()
    val a = new Setup(store).analyze()
    // Departing now when not said otherwise, at the profile's cruise altitude.
    a.get[Instant]("start").toOption.get.getEpochSecond shouldBe before.getEpochSecond +- 10
    a.get[Int]("cruiseAltitudeFt") shouldBe Right(35000)
    a.downField("path").get[String]("kind") shouldBe Right("greatCircle")
    a.get[Double]("totalDistanceKm").toOption.get shouldBe 3983.0 +- 10
    val points = a.downField("points").values.get.map(_.hcursor).toSeq
    val altitudes = points.map(_.get[Int]("altitudeFt").toOption.get)
    altitudes.head shouldBe 0
    altitudes.max shouldBe 35000
    altitudes.last shouldBe 0
    points.map(_.get[Instant]("time").toOption.get) shouldBe sorted
    // Halfway is on the great circle, and in the forecast's Moderate layer.
    val middle = points(points.size / 2)
    val (lat, lon) = RouteAnalyzer.intermediate(
      jfk.lat,
      jfk.lon,
      lax.lat,
      lax.lon,
      (points.size / 2).toDouble / (points.size - 1)
    )
    middle.get[Double]("lat").toOption.get shouldBe lat +- 0.01
    middle.get[Double]("lon").toOption.get shouldBe lon +- 0.01
    middle.get[String]("category") shouldBe Right("Moderate")
    // The person can set the departure and cruise altitude.
    val later = now.plus(3, ChronoUnit.HOURS)
    val set = new Setup(store).analyze("departure" -> later.toString.asJson, "cruiseAltitudeFt" -> 31000.asJson)
    set.get[Instant]("start") shouldBe Right(later)
    set.get[Int]("cruiseAltitudeFt") shouldBe Right(31000)
  }

  test(
    "route-analysis/aircraft-class-from-flight: the class comes from the flight's ADS-B type, else from the length"
  ) {
    val s = new Setup
    s.sighted("DAL9001", "B77W", "A5")
    val heavy = s.analyze("callsign" -> "DAL9001".asJson, onPastDay)
    heavy.get[String]("aircraftClass") shouldBe Right("Heavy")
    heavy.get[String]("aircraftType") shouldBe Right("B77W")
    heavy.downField("aircraft").get[String]("basis") shouldBe Right("type")
    notes(heavy).filter(_.contains("assumed")) shouldBe empty

    s.sighted("DAL9002", "A320", "A3")
    val medium = s.analyze("callsign" -> "DAL9002".asJson, onPastDay)
    medium.get[String]("aircraftClass") shouldBe Right("Medium")

    // Only airports given: assumed from the route's length, and said so.
    val unknown = s.analyze(onPastDay)
    unknown.get[String]("aircraftClass") shouldBe Right("Medium")
    unknown.downField("aircraft").get[String]("basis") shouldBe Right("assumed")
    notes(unknown).mkString should include("assumed a narrowbody")
    val (status, long) = s.post(
      "/analyze",
      Json.obj(
        "origin" -> place(jfk),
        "destination" -> place(Place("MXP", "MXP", 45.63, 8.72, Some("LIMC"))),
        "day" -> pastDay.toString.asJson
      )
    )
    status shouldBe Status.Ok
    long.hcursor.get[String]("aircraftClass") shouldBe Right("Heavy")
    notes(long.hcursor).mkString should include("assumed a widebody")
    AircraftResponse.assumedFor(4499).aircraftClass shouldBe AircraftClass.Medium
    AircraftResponse.assumedFor(4500).aircraftClass shouldBe AircraftClass.Heavy
  }

  test("route-analysis/flown-track-path: every path is listed, unavailable ones with why, and the best is followed") {
    val none = new Setup().analyze(onPastDay)
    val o = options(none)
    o.keySet shouldBe Set("filed", "average", "flown", "greatCircle")
    o("filed").get[Boolean]("available") shouldBe Right(false)
    o("filed").get[String]("note").toOption.get should include("Not public")
    o("average").get[String]("note").toOption.get should include("Fewer than two")
    o("flown").get[String]("note") shouldBe Right("Pick a flight to follow its last track")
    none.downField("path").get[String]("kind") shouldBe Right("greatCircle")

    val s = new Setup
    val (near, far) = (leg("abc123", 1.0, 2), leg("def456", 1.5, 3))
    s.legs(near, far)
    val picked = Seq(
      onPastDay,
      "callsign" -> "DAL286".asJson,
      "flown" -> Json.obj("hex" -> near.hex.asJson, "takeoff" -> near.takeoff.toString.asJson)
    )
    val best = s.analyze(picked*)
    options(best)("average").get[Boolean]("available") shouldBe Right(true)
    options(best)("flown").get[Boolean]("available") shouldBe Right(true)
    best.downField("path").get[String]("kind") shouldBe Right("average")
    best.downField("path").get[String]("description").toOption.get should include("last 14 days")

    // The flight's own track, shifted to the chosen departure, with its aircraft type.
    val departure = now.plus(2, ChronoUnit.HOURS)
    val flown = s.analyze((picked ++ Seq("path" -> "flown".asJson, "departure" -> departure.toString.asJson))*)
    flown.downField("path").get[String]("kind") shouldBe Right("flown")
    flown.get[Instant]("start") shouldBe Right(departure)
    flown.get[Double]("durationMinutes").toOption.get shouldBe 300.0 +- 1
    flown.get[String]("aircraftType") shouldBe Right("B763")
    val middle = flown.downField("points").values.get.toSeq.map(_.hcursor)
    val north = (cursors: Seq[io.circe.HCursor]) => cursors.map(_.get[Double]("lat").toOption.get).max
    val direct = s.analyze((picked :+ ("path" -> "greatCircle".asJson))*)
    direct.downField("path").get[String]("kind") shouldBe Right("greatCircle")
    north(middle) should be > north(direct.downField("points").values.get.toSeq.map(_.hcursor))

    // Tracks more than 200 km from their mean aren't averaged; the last track is next best.
    val spread = new Setup
    spread.legs(near, leg("def456", 8.0, 3))
    val wide = spread.analyze(picked*)
    options(wide)("average").get[Boolean]("available") shouldBe Right(false)
    options(wide)("average").get[String]("note").toOption.get should include("too spread")
    wide.downField("path").get[String]("kind") shouldBe Right("flown")
  }

  test(
    "route-analysis/analysis-load-order: a slow track search doesn't hold the answer, and refreshes don't resample"
  ) {
    val s = new Setup
    s.analyze(onPastDay) // warm up
    val search = Promise[Option[FlownLeg]]()
    Reflect
      .field[Cache[String, Future[Option[FlownLeg]]]](s.schedules, "searches")
      .put("KJFK-KLAX-DL286", search.future)
    val request = Seq(onPastDay, "flightNumber" -> "DL286".asJson, "departure" -> now.toString.asJson)
    val start = System.nanoTime()
    val a = s.analyze(request*)
    val ms = (System.nanoTime() - start) / 1000000
    ms should (be >= 450L and be < 1500L)
    options(a)("flown").get[Boolean]("pending") shouldBe Right(true)
    options(a)("flown").get[String]("note") shouldBe Right("Still looking for its last flight")

    val sampled = s.cacheSize("analyses")
    val corridors = s.cacheSize("corridors")
    // Answering started the corridor's sampling; the page's refresh while the search runs samples nothing anew.
    corridors should be > 0L
    s.analyze(request*)
    s.cacheSize("analyses") shouldBe sampled
    s.cacheSize("corridors") shouldBe corridors
    val corridorPoints = a.downField("points").values.get.map { p =>
      val c = p.hcursor
      Json.obj(Seq("lat", "lon", "altitudeFt", "time").map(k => k -> c.downField(k).focus.get)*)
    }
    s.post("/corridor", Json.obj("points" -> Json.fromValues(corridorPoints)))._1 shouldBe Status.Ok
    s.cacheSize("corridors") shouldBe corridors
    search.success(None)
  }

  test("route-analysis/lookup-flight-by-number: the timetable answers for the chosen date, with both airports placed") {
    val s = new Setup
    val day = today.plusDays(1)
    val departure = day.atTime(20, 40).toInstant(ZoneOffset.UTC)
    Reflect
      .field[Cache[String, Option[DatedFlight]]](Timetable, "flights")
      .put(
        s"DL9286-$day",
        Some(
          DatedFlight(
            "DL9286",
            "Delta",
            "JFK",
            "MXP",
            departure,
            None,
            "16:40",
            "06:45",
            1,
            Seq.empty,
            Some("Boeing 767-300ER"),
            None,
            scheduledOnDay = false,
            Seq(today)
          )
        )
      )
    val (status, json) = s.get(s"/dated?q=DL9286&date=$day")
    status shouldBe Status.Ok
    val f = json.hcursor
    (f.get[String]("origin"), f.get[String]("destination")) shouldBe ((Right("JFK"), Right("MXP")))
    (f.get[String]("departureLocal"), f.get[String]("arrivalLocal")) shouldBe ((Right("16:40"), Right("06:45")))
    f.get[String]("equipment") shouldBe Right("Boeing 767-300ER")
    f.get[Boolean]("scheduledOnDay") shouldBe Right(false)
    f.get[Seq[LocalDate]]("operatingDays") shouldBe Right(Seq(today))
    f.downField("originPlace").get[String]("code") shouldBe Right("JFK")
    f.downField("destinationPlace").get[String]("code") shouldBe Right("MXP")
    s.get("/dated?q=DL9286&date=never")._1 shouldBe Status.NotFound
  }

  test("route-analysis/lookup-flight-by-number: a callsign with a known route resolves to it") {
    val s = new Setup
    Reflect
      .field[Cache[String, Option[FlightRoute]]](s.traffic, "routeCache")
      .put("ZZZ9999", Some(FlightRoute("ZZZ9999", Some("ZZ9999"), Some("Test Air"), jfk, lax)))
    // Nothing is in the air under this made-up callsign, whether or not adsb.lol can be reached.
    val (status, json) = s.get("/lookup?q=zzz9999")
    status shouldBe Status.Ok
    val l = json.hcursor
    l.get[String]("callsign") shouldBe Right("ZZZ9999")
    l.downField("route").downField("origin").get[String]("code") shouldBe Right("JFK")
    l.downField("route").downField("destination").get[String]("code") shouldBe Right("LAX")
    l.downField("live").focus shouldBe None
  }
}
