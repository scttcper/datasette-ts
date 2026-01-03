begin;
create table cities (
  id integer primary key,
  name text not null,
  state text not null
);
create table attractions (
  id integer primary key,
  name text not null,
  city_id integer references cities(id),
  rating integer not null
);
create table tags (
  id integer primary key,
  attraction_id integer references attractions(id),
  tag text not null
);

insert into cities (id, name, state) values
  (1, 'San Francisco', 'CA'),
  (2, 'Los Angeles', 'CA'),
  (3, 'Detroit', 'MI');

insert into attractions (id, name, city_id, rating) values
  (1, 'Golden Gate Bridge', 1, 5),
  (2, 'Hollywood Sign', 2, 4),
  (3, 'Motown Museum', 3, 5);

insert into tags (id, attraction_id, tag) values
  (1, 1, 'landmark'),
  (2, 1, 'bridge'),
  (3, 2, 'sign'),
  (4, 3, 'museum');
commit;
