DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS attractions;
DROP TABLE IF EXISTS cities;
CREATE TABLE cities (
  id integer primary key,
  name text not null,
  state text not null
);
INSERT INTO cities VALUES(1,'San Francisco','CA');
INSERT INTO cities VALUES(2,'Los Angeles','CA');
INSERT INTO cities VALUES(3,'Detroit','MI');
CREATE TABLE attractions (
  id integer primary key,
  name text not null,
  city_id integer references cities(id),
  rating integer not null
);
INSERT INTO attractions VALUES(1,'Golden Gate Bridge',1,5);
INSERT INTO attractions VALUES(2,'Hollywood Sign',2,4);
INSERT INTO attractions VALUES(3,'Motown Museum',3,5);
CREATE TABLE tags (
  id integer primary key,
  attraction_id integer references attractions(id),
  tag text not null
);
INSERT INTO tags VALUES(1,1,'landmark');
INSERT INTO tags VALUES(2,1,'bridge');
INSERT INTO tags VALUES(3,2,'sign');
INSERT INTO tags VALUES(4,3,'museum');
