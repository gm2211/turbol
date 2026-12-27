/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.endpoints

import cats.effect.IO
import com.gm2211.turbol.objects.internal.storage.airports.AirportRow
import com.gm2211.turbol.services.AirportsServiceImpl
import com.gm2211.turbol.util.TestWithDb
import io.circe.parser.parse
import org.http4s.{Method, Request, Uri}

class AirportsSearchTest extends TestWithDb {

  private def airport(
    icao: String,
    iata: String,
    name: String,
    size: String,
    keywords: List[String] = Nil
  ): AirportRow =
    AirportRow(
      icao,
      iata,
      Some(name),
      Some(size),
      Some(40.0),
      Some(-73.0),
      Some("City"),
      Some("US"),
      Some(""),
      keywords
    )

  override def extraBeforeEach(): Unit = {
    txnManager.readWriteVoid { txn =>
      Seq(
        airport("KSAN", "SAN", "San Diego International", "large_airport"),
        airport("KSBA", "SBA", "Santa Barbara Municipal", "medium_airport"),
        airport("KSFO", "SFO", "San Francisco International", "large_airport"),
        airport("KSQL", "SQL", "San Carlos", "small_airport"),
        airport("KJFK", "JFK", "John F Kennedy International", "large_airport", List("idlewild", "Manhattan")),
        airport("KTEB", "TEB", "Teterboro", "medium_airport", List("Manhattan"))
      ).map(txn.airportsStore.putAirport(_))
    }.value: Unit
  }

  /** POST /search, as the page calls it: each match's ICAO code, in order. */
  private def search(query: String, limit: Int): List[String] = {
    val request = Request[IO](Method.POST, Uri.unsafeFromString("/search"))
      .withEntity(s"""{"query":"$query","limit":$limit}""")
    val app = AirportsEndpoint(AirportsServiceImpl(txnManager)).routes.orNotFound
    val body = app.run(request).flatMap(_.as[String]).unsafeRunSync()
    val airports = parse(body).toOption.get.hcursor.downField("airports")
    airports.values.get.toList.map { a =>
      a.hcursor.downField("location").succeeded shouldBe true
      a.hcursor.get[String]("icao").toOption.get
    }
  }

  test("airports/search-airports: by name, code or keyword, with each airport's location") {
    search("Teterboro", 10) shouldBe List("KTEB")
    search("jfk", 10) shouldBe List("KJFK")
    search("KSBA", 10) shouldBe List("KSBA")
    search("idlewild", 10) shouldBe List("KJFK")
    search("Manhattan", 10) shouldBe List("KJFK", "KTEB")
  }

  test("airports/search-airports: large airports first, up to the requested limit, each airport once") {
    // "san" is SAN's code and in its name, and in three other names.
    val all = search("san", 10)
    all.distinct shouldBe all
    all.take(2).toSet shouldBe Set("KSAN", "KSFO")
    all.toSet shouldBe Set("KSAN", "KSFO", "KSBA", "KSQL")
    search("San", 3).distinct.size shouldBe 3
  }

  test("airports/search-airports: a query that reads as a number is still searched as text") {
    txnManager.readWriteVoid { txn =>
      Seq(txn.airportsStore.putAirport(airport("NFFN", "NAN", "Nadi International", "large_airport", List("12"))))
    }.value: Unit
    search("NaN", 10) shouldBe List("NFFN")
    search("12", 10) shouldBe List("NFFN")
    search("999", 10) shouldBe Nil
  }

  test("airports/search-airports: spaces around a query don't change the answer, nor the cached one") {
    search(" sfo ", 7) shouldBe List("KSFO")
    search("sfo", 7) shouldBe List("KSFO")
  }
}
