-- Players who opened the puzzles but never finished one kept the old start (1500, deviation 500).
-- They start where newcomers now do: 1000, deviation 350.
update private.puzzle_players set rating = 1000, rd = 350 where rounds = 0;
