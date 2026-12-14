---
'tripsheet': patch
---

Flight numbers: a number typed without the airline field ("AA2364") came out as carrier "AA2", a bare "2364" got carrier "236", and an airline that is not a known code (or any train or drive operator) was repeated inside the number, so titles read "Rail Co Rail Co 171". The carrier is now read only from a whole designator, trains and drives keep their operator as typed, and the next start repairs items saved the old way.
