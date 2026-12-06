// 期限サマリに乗る日付 (2 日後) を YYYY-MM-DD で作る。出力: output.isoDate
var d = new Date()
d.setDate(d.getDate() + 2)
var mm = String(d.getMonth() + 1).padStart(2, "0")
var dd = String(d.getDate()).padStart(2, "0")
output.isoDate = d.getFullYear() + "-" + mm + "-" + dd
