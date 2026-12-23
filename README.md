<p align="center">
  <img src="img/logo.svg" width="128" alt="Weigh Out There logo" />
</p>

<h1 align="center">Weigh Out There</h1>

<p align="center"><b>Reach your goal weight without losing a gram. Find the planet where your bathroom scale agrees with you.</b></p>

<p align="center"><a href="https://anar-bastanov.github.io/weigh-out-there/">anar-bastanov.github.io/weigh-out-there</a></p>

Type in what you weigh and what you'd like the scale to say. Weigh Out There finds the planet, moon or star where your bathroom scale would show exactly that number, then plans the trip: how far it is, how long the drive takes, what to pack, and whether dieting would have been quicker.

## How it works

Your bathroom scale is set up for Earth's gravity. Take it somewhere with weaker gravity and it shows a smaller number; somewhere stronger, a bigger one. You haven't changed at all, only the number has.

So Weigh Out There works out how strong gravity would have to be for your goal to appear on the scale, and finds the place that comes closest. On gas giants and stars, which have nothing to stand on, it takes the gravity at the cloud tops or the visible surface.

> [!NOTE]
> The pictures are illustrations, based on what is known about each place. Nobody has photographed most of them.

> [!CAUTION]
> Not medical advice. Not travel advice either.

## Privacy

No accounts, cookies or tracking. Your numbers are kept in the page's address, so you can share the result.

## Feedback

Found a bug, a wrong number or a place that deserves a better joke? [Open an issue](https://github.com/anar-bastanov/weigh-out-there/issues).

## Running it yourself

You need [Node.js](https://nodejs.org/) to download the data, and any static file server. Build the data once, then serve the folder:

```sh
node scripts/build-data.mjs
python -m http.server 8000
```

Then open `http://localhost:8000`.

## License

Copyright &copy; 2026 Anar Bastanov <br>
Licensed under the [MIT License](LICENSE). <br>
Exoplanet data from the [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/).
