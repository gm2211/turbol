/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.storage.stores

import com.gm2211.turbol.objects.internal.model.airports.ICAOCode
import com.gm2211.turbol.objects.internal.storage.airports.AirportRow
import com.gm2211.turbol.objects.internal.storage.capabilities.{CanReadDB, CanWriteToDB}
import com.gm2211.turbol.util.{SqlCol, SqlTable}
import doobie.*
import doobie.implicits.*

trait AirportsStore extends DBStore {
  def putAirport(airport: AirportRow)(using CanReadDB.type, CanWriteToDB.type): ConnectionIO[Unit]

  def getAirport(airportCode: ICAOCode)(using CanReadDB.type): ConnectionIO[Option[AirportRow]]

  def search(query: String, limit: Int = 50)(using CanReadDB.type): ConnectionIO[List[AirportRow]]
}

final class AirportsStoreImpl extends AirportsStore {
  import AirportsStore.*

  override def putAirport(airport: AirportRow)(using CanReadDB.type, CanWriteToDB.type): doobie.ConnectionIO[Unit] = {
    val lowerCaseKeywords: List[String] = airport.keywords.map(_.toLowerCase())
    doob"""
          insert into $airportsTable ($allColumns) values (
            ${airport.icaoCode},
            ${airport.iataCode},
            ${airport.airportName},
            ${airport.airportType},
            ${airport.latitudeDeg},
            ${airport.longitudeDeg},
            ${airport.municipality},
            ${airport.isoCountry},
            ${airport.localCode},
            $lowerCaseKeywords
          ) on conflict ($icaoCodeCol) do update
            set $iataCodeCol = ${airport.iataCode},
                $airportNameCol = ${airport.airportName},
                $airportTypeCol = ${airport.airportType},
                $latitudeDegCol = ${airport.latitudeDeg},
                $longitudeDegCol = ${airport.longitudeDeg},
                $municipalityCol = ${airport.municipality},
                $isoCountryCol = ${airport.isoCountry},
                $localCodeCol = ${airport.localCode},
                $keywordsCol = $lowerCaseKeywords
         """.updateWithLogger.run.map(_ => ())
  }

  override def getAirport(airportCode: ICAOCode)(using CanReadDB.type): ConnectionIO[Option[AirportRow]] = {
    doob"""
      select $allColumns
      from $airportsTable
      where icao_code = ${airportCode}
    """.queryWithLogger[AirportRow].option
  }

  override def search(query: String, limit: Int = 50)(using CanReadDB.type): ConnectionIO[List[AirportRow]] = {
    val likeQuery = s"%${query.toLowerCase}%"
    val keywordQuery = if (query.length > 5) {
      s"%${query.toLowerCase()}%"
    } else {
      s"${query.toLowerCase()}"
    }
    // Built with doobie's own `fr`, which binds every value as text: `doob` turns a string that reads as a number
    // (a query of "12", or "NaN", Nadi's code) into one, which the database can't match against text.
    val Seq(icao, iata, airportName, airportType, country, localCode, keywords, airports) = Seq(
      icaoCodeCol.value,
      iataCodeCol.value,
      airportNameCol.value,
      airportTypeCol.value,
      isoCountryCol.value,
      localCodeCol.value,
      keywordsCol.value,
      airportsTable.value
    ).map(Fragment.const(_))
    val codeMatches = fr"(" ++ icao ++ fr"ilike $likeQuery or" ++ iata ++ fr"ilike $likeQuery)"
    // Code matches before the rest, large airports first within each. One row per airport: a union of the two kinds of
    // match listed an airport twice when both applied, using up the limit.
    val rank = fr"(case when" ++ codeMatches ++ fr"then 10 else 100 end) * (case when" ++ airportType ++
      fr"= 'large_airport' then 1 else 2 end)"

    (fr"select *," ++ rank ++ fr"as rank from" ++ airports ++
      fr"where" ++ codeMatches ++
      fr"or" ++ airportName ++ fr"ilike $likeQuery" ++
      fr"or" ++ airportType ++ fr"ilike $likeQuery" ++
      fr"or" ++ country ++ fr"ilike $likeQuery" ++
      fr"or" ++ localCode ++ fr"ilike $likeQuery" ++
      fr"or" ++ icao ++ fr"in (select" ++ icao ++ fr"from" ++ airports ++ fr", unnest(" ++ keywords ++
      fr") as keyword where keyword ilike $keywordQuery)" ++
      fr"order by rank limit $limit").queryWithLogger[AirportRow].to[List]
  }

  override def createTableIfNotExists(): ConnectionIO[Any] = {
    for {
      _ <- doob"""create table if not exists $airportsTable (
                $icaoCodeCol varchar(10) not null primary key,
                $iataCodeCol varchar(3) not null,
                $airportNameCol varchar(255),
                $airportTypeCol varchar(20),
                $latitudeDegCol double precision,
                $longitudeDegCol double precision,
                $municipalityCol varchar(255),
                $isoCountryCol varchar(2),
                $localCodeCol varchar(10),
                $keywordsCol varchar(255) array
              )
            """.update.run
      _ <- doob"create index if not exists airports_icao_code_idx on $airportsTable ($icaoCodeCol)".update.run
      _ <- doob"create index if not exists airports_iata_code_idx on $airportsTable ($iataCodeCol)".update.run
    } yield ()
  }
}

object AirportsStore {
  private[stores] val airportsTable = SqlTable("airports")
  private[stores] val icaoCodeCol = SqlCol("icao_code")
  private[stores] val iataCodeCol = SqlCol("iata_code")
  private[stores] val airportNameCol = SqlCol("airport_name")
  private[stores] val airportTypeCol = SqlCol("airport_type")
  private[stores] val latitudeDegCol = SqlCol("latitude_deg")
  private[stores] val longitudeDegCol = SqlCol("longitude_deg")
  private[stores] val municipalityCol = SqlCol("municipality")
  private[stores] val isoCountryCol = SqlCol("iso_country")
  private[stores] val localCodeCol = SqlCol("local_code")
  private[stores] val keywordsCol = SqlCol("keywords")

  private[stores] val allColumns = List(
    icaoCodeCol,
    iataCodeCol,
    airportNameCol,
    airportTypeCol,
    latitudeDegCol,
    longitudeDegCol,
    municipalityCol,
    isoCountryCol,
    localCodeCol,
    keywordsCol
  )
}
