/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.endpoints

import cats.effect.IO
import com.gm2211.turbol.live.{LiveAircraft, LiveFlightTracker, LiveTrafficService}
import com.gm2211.turbol.turbulence.TurbulenceStore
import com.gm2211.turbol.util.{BaseTest, Reflect}
import io.circe.Json
import io.circe.parser.parse
import org.http4s.{Method, Request, ServerSentEvent, Uri}
import org.typelevel.ci.CIString

import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import scala.concurrent.Future
import scala.concurrent.duration.*

class LiveStreamTest extends BaseTest {
  // No ground speed, so it stays put between updates and the analysis of the path ahead doesn't change.
  private val plane = LiveAircraft(
    "bbb001",
    None,
    None,
    Some("A320"),
    Some("A3"),
    38.512345,
    -95.054321,
    Some(35000),
    onGround = false,
    None,
    Some(270),
    None,
    0
  )

  test(
    "follow-flight/follow-updates-every-ten-seconds: follow-flight/follow-updates-delivered-promptly: the stream sends an update at once and every 10 s, unbuffered"
  ) {
    val traffic = new LiveTrafficService
    Reflect
      .field[ConcurrentHashMap[LiveTrafficService.Cell, (Instant, Seq[LiveAircraft])]](traffic, "cells")
      .put(LiveTrafficService.Cell(0, 0), (Instant.now(), Seq(plane)))
    val endpoint = LiveEndpoint(new TurbulenceStore, traffic)
    // adsb.lol, asked from the second update on, has nothing to add.
    Reflect
      .field[ConcurrentHashMap[String, Future[Option[LiveAircraft]]]](
        Reflect.field[LiveFlightTracker](endpoint, "tracker"),
        "fetching"
      )
      .put("bbb001", Future.successful(None))

    val response = endpoint.routes.orNotFound
      .run(Request[IO](Method.GET, Uri.unsafeFromString("/flights/bbb001/stream")))
      .unsafeRunSync()
    val header = (name: String) => response.headers.get(CIString(name)).map(_.head.value)
    header("Cache-Control").get should include("no-transform")
    header("X-Accel-Buffering") shouldBe Some("no")
    header("Content-Encoding") shouldBe None

    val start = System.nanoTime()
    val events = response.body
      .through(ServerSentEvent.decoder[IO])
      .map(e => (e, (System.nanoTime() - start) / 1000000))
      .take(4)
      .compile
      .toList
      .timeout(20.seconds)
      .unsafeRunSync()

    val (data, comments) = events.partition(_._1.data.isDefined)
    events.map(_._1.comment.isDefined) shouldBe List(false, true, false, true)
    comments.map(_._1.comment) shouldBe List(Some("flush"), Some("flush"))
    // Each event's flush follows it closely, and doesn't wait for the next update.
    events(1)._2 - events(0)._2 should be < 1500L
    events(0)._2 should be < 3000L
    (events(2)._2 - events(0)._2) should (be > 8500L and be < 12500L)

    val updates = data.map(e => parse(e._1.data.get).getOrElse(Json.Null).hcursor)
    val first = updates(0)
    val second = updates(1)
    val points = (c: io.circe.HCursor) => c.downField("ahead").downField("points").values.get.toSeq
    first.get[String]("status") shouldBe Right("tracking")
    points(first).size should be > 30
    // Numbers on the path are rounded to what the map can show.
    points(first).head.hcursor.get[Double]("lat") shouldBe Right(38.5123)
    points(first).head.hcursor.get[Double]("lon") shouldBe Right(-95.0543)
    // The unchanged path isn't sent again; the aircraft and summary are.
    points(second) shouldBe empty
    second.downField("aircraft").get[String]("hex") shouldBe Right("bbb001")
    second.downField("upcoming").get[String]("headline").isRight shouldBe true
  }
}
