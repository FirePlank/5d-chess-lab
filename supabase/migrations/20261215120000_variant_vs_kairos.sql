-- Whether a finished variant game was a game against Kairos: every seat but one is Kairos's
-- (`engines`, its level per seat). A game with Kairos in a seat and another person (Hand and
-- Brain with Kairos as one hand or brain) is a game against people. The profile's tabs filter on it.

alter table public.variant_games add column vs_kairos boolean
  generated always as (engines is not null and cardinality(array_remove(engines, null)) = seats - 1) stored;
