import {it,expect} from 'vitest'
import {browseOffsets} from './browse-offsets.mjs'

const rows=[
 {postings:[['genre','adventure'],['genre','strategy'],['genre','rpg'],['platform','pc']]},
 {postings:[['genre','adventure'],['genre','adventure'],['platform','playstation 4'],['year','2024']]},
 {postings:[['genre','adventure'],['platform','playstation 5'],['year','2025']]},
]
const query={genre:'Adventure',platform:'All',year:'',monetization:'All'}
it('retains verified ordering and exclusions across filters and generation replacement',()=>{
 const old={rows,browse:[2,0,1]}
 expect(browseOffsets(old,query)).toEqual([2,1])
 expect(browseOffsets(old,{...query,platform:'PlayStation 5',year:'2024'})).toEqual([1])
 expect(browseOffsets({rows,browse:[0,1]},query)).toEqual([1])
 expect(browseOffsets(old,{...query,genre:'none'})).toEqual([])
 expect(browseOffsets(old,{...query,genre:'RPG'})).toEqual([0])
})