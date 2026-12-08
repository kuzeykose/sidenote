module Inventory where

data Item = Item
  { itemName :: String
  , itemQty  :: Int
  }

restock :: Int -> Item -> Item
restock n item
  | n <= 0    = item
  | otherwise = item { itemQty = itemQty item + n }

totalQty :: [Item] -> Int
totalQty = sum . map itemQty
