module Stack = struct
  type 'a t = 'a list

  let empty = []

  let push x s =
    x :: s

  let pop = function
    | [] -> None
    | x :: rest -> Some (x, rest)
end
