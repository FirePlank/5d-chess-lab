-- Two puzzles were moved by single rounds from brand-new players, before such rounds stopped
-- moving puzzles (20261220140000). Back to their estimate.
update public.puzzles set rating = initial_rating, rd = 150
 where id in ('e91fb055e809a49b', '678fd6975890f080') and plays <= 1;
